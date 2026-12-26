// =============================================================================
//  FIRING ORDER  -  a physically based engine sound simulator in pure C++17
//  SPDX-License-Identifier: MIT
// =============================================================================
//
//  There are no audio samples and no third-party libraries in here. Every sound
//  is the by-product of a small engine simulation that runs 96,000 times a second:
//
//    * each cylinder has a real volume, pressure, temperature and gas mass
//    * valves / ports open by crank angle and let gas flow through them
//    * fuel burns over a range of crank angle, which pushes the piston
//    * pressure waves travel along headers, collectors, mufflers and tailpipes,
//      reflect at every joint, and steepen into the "rasp" of a loud exhaust
//    * the crankshaft, clutch, gearbox and car are what set the RPM
//
//  So the V8 burble comes from the firing order, the boxer rumble from unequal
//  headers, and the lumpy idle from exhaust gas diluting the next charge.
//
//  BUILD
//    Linux     g++ -O2 -std=c++17 firing-order.cpp -o firing-order -pthread -ldl
//    macOS     clang++ -O2 -std=c++17 firing-order.cpp -o firing-order -framework AudioToolbox
//    Windows   cl /O2 /std:c++17 /EHsc /utf-8 firing-order.cpp           (Visual Studio)
//              g++ -O2 -std=c++17 firing-order.cpp -o firing-order.exe -static -lwinmm   (MinGW)
//    (always build with optimisation on; a debug build may be too slow for live audio)
//
//  RUN
//    firing-order                              interactive, live sound
//    firing-order --list                       list the engines
//    firing-order --render 3 out.wav 30        render engine 3 to a WAV, 30 seconds
//    firing-order --render-all folder 30       render every engine
//    firing-order --driveby 61 pass.wav 20        roadside recording: the car passes a fixed mic
//
//    firing-order --test                       check every engine on this computer
//
//  ADD YOUR OWN ENGINE: see makeEngines() in engine-core.hpp, section 5. Loudness is set automatically.
//  (firing-order.cpp and engine-core.hpp must sit in the same folder.)
// =============================================================================

#if defined(_WIN32)
  #ifndef NOMINMAX
  #define NOMINMAX
  #endif
  #ifndef WIN32_LEAN_AND_MEAN
  #define WIN32_LEAN_AND_MEAN
  #endif
  #include <windows.h>
  #include <mmsystem.h>
  #ifdef _MSC_VER
    #pragma comment(lib, "winmm.lib")
    #pragma comment(lib, "user32.lib")
  #endif
#else
  #include <dlfcn.h>
  #include <fcntl.h>
  #include <signal.h>
  #include <termios.h>
  #include <sys/ioctl.h>
  #include <unistd.h>
  #if defined(__APPLE__)
    #include <AudioToolbox/AudioToolbox.h>
  #endif
#endif
#if defined(__SSE2__) || defined(_M_X64)
  #include <xmmintrin.h>
  #define HAS_SSE 1
#endif

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <complex>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "engine-core.hpp"      // sections 1-7: simulation, engines, mixing

// =============================================================================
//  8. WAV FILES
// =============================================================================

class WavWriter {
public:
    bool open(const std::string& path) {
        f = std::fopen(path.c_str(), "wb");
        if (!f) return false;
        n = 0; header(); return true;
    }
    void write(const float* x, size_t samples) {
        if (!f) return;
        std::vector<unsigned char> b(samples * 2);
        for (size_t i = 0; i < samples; ++i) {
            const double d = (dithRng.uni() + dithRng.uni() - 1.0) / 32767.0;
            int v = static_cast<int>(std::lround(clampd(x[i] + d, -1, 1) * 32767));
            b[2 * i] = static_cast<unsigned char>(v & 255); b[2 * i + 1] = static_cast<unsigned char>((v >> 8) & 255);
        }
        std::fwrite(b.data(), 1, b.size(), f); n += static_cast<uint32_t>(b.size());
    }
    void close() { if (f) { std::fseek(f, 0, SEEK_SET); header(); std::fclose(f); f = nullptr; } }
    bool active() const { return f != nullptr; }
    ~WavWriter() { close(); }
private:
    FILE* f = nullptr; uint32_t n = 0; Rng dithRng;
    void u32(uint32_t v) { unsigned char b[4] = {(unsigned char)v, (unsigned char)(v >> 8), (unsigned char)(v >> 16), (unsigned char)(v >> 24)}; std::fwrite(b, 1, 4, f); }
    void u16(uint16_t v) { unsigned char b[2] = {(unsigned char)v, (unsigned char)(v >> 8)}; std::fwrite(b, 1, 2, f); }
    void header() {
        std::fwrite("RIFF", 1, 4, f); u32(36 + n); std::fwrite("WAVEfmt ", 1, 8, f);
        u32(16); u16(1); u16(2); u32(RATE); u32(RATE * 4); u16(4); u16(16);
        std::fwrite("data", 1, 4, f); u32(n);
    }
};

static bool renderFile(const EngineSpec& spec, const std::string& path, double seconds, int mic = 0, bool log = false) {
    Engine e(spec); Studio st; AutoDriver d; WavWriter w;
    st.mic = mic; st.volume = 0.9;
    if (!w.open(path)) { std::fprintf(stderr, "Cannot write %s\n", path.c_str()); return false; }
    e.start();
    const int block = 256; std::vector<float> buf(block * 2);
    const long total = static_cast<long>(seconds * RATE); double peakRpm = 0, peakKw = 0;
    for (long i = 0, k = 0; i < total; i += block, ++k) {
        d.drive(e, block / static_cast<double>(RATE));
        const double left = static_cast<double>(total - i) / RATE;
        st.render(e, buf.data(), block, clampd(left / 0.6, 0, 1), clampd((left - block / (double)RATE) / 0.6, 0, 1));
        w.write(buf.data(), buf.size());
        const Telemetry t = e.telemetry();
        peakRpm = std::max(peakRpm, t.rpm); peakKw = std::max(peakKw, t.kw);
        if (log && k % 19 == 0) {
            char flags[64] = "";
            if (t.deact) std::strcat(flags, " DEACT");
            if (t.jake) std::strcat(flags, " JAKE");
            if (t.vtec) std::strcat(flags, " VTEC");
            if (t.camDeg > 2) { char cb[24]; std::snprintf(cb, sizeof cb, " CAM+%0.0f", t.camDeg); std::strcat(flags, cb); }
            std::printf("%6.2f rpm %6.0f gear %d v %5.1f thr %.2f map %.2f boost %.2f kW %5.0f slip %+.2f%s\n",
                        static_cast<double>(i) / RATE, t.rpm, t.gear, t.kmh, t.throttle, t.map, t.boost, t.kw, t.slip, flags);
        }
    }
    w.close();
    std::printf("%-22s -> %s   (peak %.0f rpm, %.0f kW)\n", spec.name.c_str(), path.c_str(), peakRpm, peakKw);
    return true;
}

// =============================================================================
//  9. LIVE AUDIO OUTPUT: talks straight to the operating system
// =============================================================================

// A roadside recording: the car launches from up the road, passes a fixed microphone
// 8 m from its lane and recedes. Distance sets the loudness and the air absorption;
// the changing delay gives the Doppler pitch dive.
static bool renderDriveBy(const EngineSpec& spec, const std::string& path, double seconds) {
    if (spec.propeller) { std::fprintf(stderr, "Drive-by needs a car, not a propeller.\n"); return false; }
    Engine e(spec); Studio st; AutoDriver d; WavWriter w;
    st.mic = 0; st.volume = 0.9;
    if (!w.open(path)) { std::fprintf(stderr, "Cannot write %s\n", path.c_str()); return false; }
    e.start();
    const int block = 256; std::vector<float> buf(block * 2);
    Delay dL, dR; dL.init(30000); dR.init(30000);
    OnePole airL, airR;
    double x = -70;                                   // metres from the microphone, up the road
    double peakRpm = 0, peakKw = 0;
    const long total = static_cast<long>(seconds * RATE);
    auto softClip = [](double v) { const double a = std::fabs(v); return a <= 0.9 ? v : (v < 0 ? -1 : 1) * (0.9 + 0.09 * std::tanh((a - 0.9) / 0.09)); };
    for (long i = 0; i < total; i += block) {
        d.drive(e, block / static_cast<double>(RATE));
        const double left = static_cast<double>(total - i) / RATE;
        st.render(e, buf.data(), block, clampd(left / 0.6, 0, 1), clampd((left - block / (double)RATE) / 0.6, 0, 1));
        const Telemetry t = e.telemetry();
        x += t.kmh / 3.6 * block / static_cast<double>(RATE);
        const double dist = std::sqrt(x * x + 64.0);
        const double delay = std::min(dist / 343.0 * RATE, 28000.0);
        double g = std::min(1.0, 8.0 / dist) * 1.35;            // makeup: the pass is brief, most of it far away
        if (dist > 150) g *= clampd((190.0 - dist) / 40.0, 0, 1);     // gone: fade the tail away
        const double fc = clampd(9000.0 * std::pow(8.0 / dist, 0.7), 300, 9000);
        airL.set(fc, RATE); airR.set(fc, RATE);
        for (int n = 0; n < block; ++n) {
            dL.write(buf[2 * n]); dR.write(buf[2 * n + 1]);
            buf[2 * n]     = static_cast<float>(softClip(airL.lp(dL.read(delay)) * g));
            buf[2 * n + 1] = static_cast<float>(softClip(airR.lp(dR.read(delay)) * g));
        }
        w.write(buf.data(), buf.size());
        peakRpm = std::max(peakRpm, t.rpm); peakKw = std::max(peakKw, t.kw);
    }
    w.close();
    std::printf("%-22s -> %s   (drive-by, peak %.0f rpm, %.0f kW)\n", spec.name.c_str(), path.c_str(), peakRpm, peakKw);
    return true;
}

using FillFn = std::function<void(float* stereo, int frames)>;
constexpr int BLOCK = 512;

static void toPcm(const float* in, int16_t* out, int n) {
    thread_local Rng dith;   // triangular-pdf dither: quiet parts stay clean instead of stair-stepping
    for (int i = 0; i < n; ++i) {
        const double d = (dith.uni() + dith.uni() - 1.0) / 32767.0;
        out[i] = static_cast<int16_t>(std::lround(clampd(in[i] + d, -1, 1) * 32767));
    }
}

#if defined(_WIN32)
class AudioOut {
public:
    bool start(FillFn fn, std::string& err) {
        fill = std::move(fn);
        WAVEFORMATEX wf{}; wf.wFormatTag = WAVE_FORMAT_PCM; wf.nChannels = 2; wf.nSamplesPerSec = RATE;
        wf.wBitsPerSample = 16; wf.nBlockAlign = 4; wf.nAvgBytesPerSec = RATE * 4;
        ev = CreateEvent(nullptr, FALSE, FALSE, nullptr);
        if (waveOutOpen(&dev, WAVE_MAPPER, &wf, reinterpret_cast<DWORD_PTR>(ev), 0, CALLBACK_EVENT) != MMSYSERR_NOERROR) {
            err = "no Windows audio output device could be opened"; return false;
        }
        run = true;
        th = std::thread([this] {
            SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL); flushDenormals();
            std::vector<float> f(BLOCK * 2);
            for (int i = 0; i < NB; ++i) {
                hdr[i] = WAVEHDR{}; hdr[i].lpData = reinterpret_cast<LPSTR>(pcm[i]); hdr[i].dwBufferLength = BLOCK * 4;
                waveOutPrepareHeader(dev, &hdr[i], sizeof(WAVEHDR)); hdr[i].dwFlags |= WHDR_DONE;
            }
            while (run) {
                bool any = false;
                for (auto& h : hdr) if (h.dwFlags & WHDR_DONE) {
                    fill(f.data(), BLOCK); toPcm(f.data(), reinterpret_cast<int16_t*>(h.lpData), BLOCK * 2);
                    h.dwFlags &= ~static_cast<DWORD>(WHDR_DONE); waveOutWrite(dev, &h, sizeof(WAVEHDR)); any = true;
                }
                if (!any) WaitForSingleObject(ev, 50);
            }
        });
        return true;
    }
    void stop() {
        if (!run) return;
        run = false; SetEvent(ev); th.join();
        waveOutReset(dev); for (auto& h : hdr) waveOutUnprepareHeader(dev, &h, sizeof(WAVEHDR));
        waveOutClose(dev); CloseHandle(ev);
    }
    ~AudioOut() { stop(); }
private:
    static constexpr int NB = 5;
    HWAVEOUT dev = nullptr; HANDLE ev = nullptr; WAVEHDR hdr[NB]{}; int16_t pcm[NB][BLOCK * 2]{};
    std::thread th; std::atomic<bool> run{false}; FillFn fill;
};

#elif defined(__APPLE__)
class AudioOut {
public:
    bool start(FillFn fn, std::string& err) {
        fill = std::move(fn);
        AudioStreamBasicDescription d{}; d.mSampleRate = RATE; d.mFormatID = kAudioFormatLinearPCM;
        d.mFormatFlags = kLinearPCMFormatFlagIsSignedInteger | kLinearPCMFormatFlagIsPacked;
        d.mBytesPerPacket = d.mBytesPerFrame = 4; d.mFramesPerPacket = 1; d.mChannelsPerFrame = 2; d.mBitsPerChannel = 16;
        if (AudioQueueNewOutput(&d, cb, this, nullptr, nullptr, 0, &q) != noErr) { err = "no macOS audio output could be opened"; return false; }
        run = true;
        for (int i = 0; i < 4; ++i) { AudioQueueBufferRef b; AudioQueueAllocateBuffer(q, BLOCK * 4, &b); cb(this, q, b); }
        AudioQueueStart(q, nullptr); return true;
    }
    void stop() { if (run) { run = false; AudioQueueStop(q, true); AudioQueueDispose(q, true); } }
    ~AudioOut() { stop(); }
private:
    static void cb(void* u, AudioQueueRef q, AudioQueueBufferRef b) {
        auto* self = static_cast<AudioOut*>(u); if (!self->run) return;
        flushDenormals(); float f[BLOCK * 2]; self->fill(f, BLOCK);
        toPcm(f, static_cast<int16_t*>(b->mAudioData), BLOCK * 2);
        b->mAudioDataByteSize = BLOCK * 4; AudioQueueEnqueueBuffer(q, b, 0, nullptr);
    }
    AudioQueueRef q = nullptr; std::atomic<bool> run{false}; FillFn fill;
};

#else   // Linux: ALSA, loaded at run time so no -dev package is needed (works with PipeWire / PulseAudio too)
static void alsaSilent(const char*, int, const char*, int, const char*, ...) {}

class AudioOut {
public:
    bool start(FillFn fn, std::string& err) {
        fill = std::move(fn);
        lib = dlopen("libasound.so.2", RTLD_NOW);
        if (!lib) { err = "libasound.so.2 (ALSA) is not installed"; return false; }
        auto open = reinterpret_cast<int (*)(void**, const char*, int, int)>(dlsym(lib, "snd_pcm_open"));
        auto params = reinterpret_cast<int (*)(void*, int, int, unsigned, unsigned, int, unsigned)>(dlsym(lib, "snd_pcm_set_params"));
        writei = reinterpret_cast<long (*)(void*, const void*, unsigned long)>(dlsym(lib, "snd_pcm_writei"));
        recover = reinterpret_cast<int (*)(void*, int, int)>(dlsym(lib, "snd_pcm_recover"));
        closeFn = reinterpret_cast<int (*)(void*)>(dlsym(lib, "snd_pcm_close"));
        // ALSA prints its own complaints to stderr; keep them off the dashboard.
        auto quiet = reinterpret_cast<int (*)(void*)>(dlsym(lib, "snd_lib_error_set_handler"));
        if (quiet) quiet(reinterpret_cast<void*>(&alsaSilent));
        if (!open || !params || !writei || !recover || !closeFn || open(&pcm, "default", 0, 0) < 0) { err = "no ALSA output device could be opened"; return false; }
        if (params(pcm, 2 /*S16_LE*/, 3 /*interleaved*/, 2, RATE, 1, 45000) < 0) { closeFn(pcm); err = "the audio device refused 48 kHz stereo"; return false; }
        run = true;
        th = std::thread([this] {
            flushDenormals();
            std::vector<float> f(BLOCK * 2); std::vector<int16_t> s(BLOCK * 2);
            while (run) {
                fill(f.data(), BLOCK); toPcm(f.data(), s.data(), BLOCK * 2);
                int done = 0;
                while (done < BLOCK && run) {
                    long r = writei(pcm, s.data() + done * 2, static_cast<unsigned long>(BLOCK - done));
                    if (r < 0) { if (recover(pcm, static_cast<int>(r), 1) < 0) { std::this_thread::sleep_for(std::chrono::milliseconds(20)); break; } }
                    else done += static_cast<int>(r);
                }
            }
        });
        return true;
    }
    void stop() { if (run) { run = false; th.join(); closeFn(pcm); } }
    ~AudioOut() { stop(); }
private:
    void *lib = nullptr, *pcm = nullptr;
    long (*writei)(void*, const void*, unsigned long) = nullptr;
    int (*recover)(void*, int, int) = nullptr; int (*closeFn)(void*) = nullptr;
    std::thread th; std::atomic<bool> run{false}; FillFn fill;
};
#endif

// =============================================================================
//  10. KEYBOARD AND SCREEN
// =============================================================================

// Send a UTF-8 string to the terminal in one go.
static void screenWrite(const std::string& s) {
#if defined(_WIN32)
    const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    std::wstring w(static_cast<size_t>(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), &w[0], n);
    DWORD done = 0;
    WriteConsoleW(GetStdHandle(STD_OUTPUT_HANDLE), w.data(), static_cast<DWORD>(n), &done, nullptr);
#else
    std::fwrite(s.data(), 1, s.size(), stdout); std::fflush(stdout);
#endif
}

enum Key { KNone = 0, KUp = 1000, KDown, KLeft, KRight, KPgUp, KPgDn };

#if defined(_WIN32)
  #define KEYS_ON  ""
  #define KEYS_OFF ""
#else
  #define KEYS_ON  "\x1b[>11u\x1b[?1004h"        // ask for key-up and focus reports; others ignore this
  #define KEYS_OFF "\x1b[?1004l\x1b[<u"
#endif

class Console {
public:
    bool gas = false, braking = false, clutch = false;
    bool realKeys = false;                                           // true once we know the terminal reports key-up
    double gasLevel() const { return gas ? (realKeys || repeating ? 1.0 : 0.35) : 0.0; }

#if defined(_WIN32)
    Console() {
        hin = GetStdHandle(STD_INPUT_HANDLE); hout = GetStdHandle(STD_OUTPUT_HANDLE);
        GetConsoleMode(hin, &oldIn); GetConsoleMode(hout, &oldOut); oldCp = GetConsoleOutputCP();
        SetConsoleMode(hin, ENABLE_EXTENDED_FLAGS | ENABLE_WINDOW_INPUT);
        SetConsoleMode(hout, oldOut | 0x0001 | 0x0004 /*ANSI colours*/); SetConsoleOutputCP(65001);
        enter(); realKeys = true;
    }
    ~Console() { leave(); SetConsoleMode(hin, oldIn); SetConsoleMode(hout, oldOut); SetConsoleOutputCP(oldCp); }
    std::vector<int> poll() {                                        // Windows reports real key-up events
        std::vector<int> keys; DWORD n = 0;
        while (GetNumberOfConsoleInputEvents(hin, &n) && n > 0) {
            INPUT_RECORD r; DWORD got = 0; if (!ReadConsoleInputW(hin, &r, 1, &got) || !got) break;
            if (r.EventType == FOCUS_EVENT && !r.Event.FocusEvent.bSetFocus) gas = braking = clutch = false;
            if (r.EventType != KEY_EVENT) continue;
            const auto& k = r.Event.KeyEvent; const bool down = k.bKeyDown != 0; const WORD vk = k.wVirtualKeyCode;
            int code = 0;
            if (vk == VK_PRIOR) code = KPgUp; else if (vk == VK_NEXT) code = KPgDn;
            else if (vk == VK_UP) code = KUp; else if (vk == VK_DOWN) code = KDown; else if (vk == VK_LEFT) code = KLeft; else if (vk == VK_RIGHT) code = KRight;
            else if (k.uChar.UnicodeChar) code = k.uChar.UnicodeChar;
            if (vk == 'W' || vk == VK_UP) { gas = down; if (down) keys.push_back('w'); continue; }
            if (vk == 'S' || vk == VK_DOWN) { braking = down; if (down) keys.push_back('s'); continue; }
            if (vk == 'V') { clutch = down; continue; }
            if (down && held(vk)) continue;                          // ignore auto-repeat, one press is one action
            if (vk < 256) isDown[vk] = down;
            if (down && code) keys.push_back(code);
        }
        return keys;
    }
private:
    bool repeating = false, isDown[256]{};
    bool held(WORD vk) const { return vk < 256 && isDown[vk] && vk != VK_OEM_PLUS && vk != VK_OEM_MINUS && vk != VK_ADD && vk != VK_SUBTRACT; }
    HANDLE hin, hout; DWORD oldIn = 0, oldOut = 0; UINT oldCp = 0;
#else
    Console() {
        tcgetattr(0, &old); termios t = old; t.c_lflag &= ~static_cast<tcflag_t>(ICANON | ECHO); t.c_cc[VMIN] = 0; t.c_cc[VTIME] = 0;
        tcsetattr(0, TCSANOW, &t); enter();
    }
    ~Console() { leave(); tcsetattr(0, TCSANOW, &old); }
    // Modern terminals (kitty, Ghostty, WezTerm, foot, iTerm2, recent others) can report when
    // a key is let go; we ask for that. Older ones only repeat a held key, so there the first
    // press is held until repeat begins, and the pedal lifts soon after the repeats stop.
    std::vector<int> poll() {
        std::vector<int> keys; char b[256]; ssize_t n;
        while ((n = read(0, b, sizeof b)) > 0) in.append(b, static_cast<size_t>(n));
        const auto now = Clock::now();
        if (escWas && in.size() == 1 && in[0] == '\x1b') {
            if (now - escSince > std::chrono::milliseconds(80)) { keys.push_back(27); in.clear(); escWas = false; }
            else return keys;                                            // could still turn into an escape sequence
        } else escWas = false;
        size_t i = 0;
        while (i < in.size()) {
            const unsigned char c = static_cast<unsigned char>(in[i]);
            if (c != 27) { press(c, 1, now, keys); ++i; continue; }
            if (i + 1 >= in.size()) { if (!escWas) { escSince = now; escWas = true; } break; }   // lone Escape: give a following sequence 80 ms to arrive
            if (in[i + 1] != '[' && in[i + 1] != 'O') { i += 2; continue; }
            size_t e = i + 2;
            while (e < in.size() && !(in[e] >= '@' && in[e] <= '~')) ++e;
            if (e >= in.size()) break;                                           // sequence not complete yet
            sequence(in.substr(i + 2, e - i - 2), in[e], now, keys);
            i = e + 1;
        }
        in.erase(0, i);
        if (!realKeys) {
            if (now > gasUntil) gas = repeating = false;
            if (now > brakeUntil) braking = false;
            if (now > clutchUntil) clutch = false;
        }
        return keys;
    }
private:
    using Clock = std::chrono::steady_clock;
    Clock::time_point gasUntil{}, brakeUntil{}, clutchUntil{}, escSince{};
    bool escWas = false;
    std::string in; bool repeating = false;

    void sequence(const std::string& p, char end, Clock::time_point now, std::vector<int>& keys) {
        if (end == 'O' && p.empty()) { gas = braking = clutch = false; return; }   // window lost focus
        int code = 0, mods = 1, event = 1;
        std::sscanf(p.c_str(), "%d", &code);
        const size_t semi = p.find(';');
        if (semi != std::string::npos) std::sscanf(p.c_str() + semi + 1, "%d:%d", &mods, &event);
        if (end == '~') { if (code == 5) code = KPgUp; else if (code == 6) code = KPgDn; else return; }
        else if (end == 'u') { realKeys = true; if (((mods - 1) & 4) && code == 'c') code = 3; }
        else if (end >= 'A' && end <= 'D') { const int k[4] = {KUp, KDown, KRight, KLeft}; code = k[end - 'A']; }
        else return;
        press(code, event, now, keys);
    }
    void press(int k, int event, Clock::time_point now, std::vector<int>& keys) {   // event: 1 down, 2 repeat, 3 up
        if (k >= 'A' && k <= 'Z') k += 32;
        if (k == KUp) k = 'w';
        if (k == KDown) k = 's';
        auto pedalKey = [&](bool& on, Clock::time_point& until) {
            if (realKeys) { on = event != 3; return; }
            if (on && k == 'w') repeating = true;
            until = now + std::chrono::milliseconds(on ? 140 : 560); on = true;
        };
        if (k == 'w') pedalKey(gas, gasUntil);
        else if (k == 's') pedalKey(braking, brakeUntil);
        else if (k == 'v') { pedalKey(clutch, clutchUntil); return; }
        else if (event == 2 && k != '+' && k != '=' && k != '-') return;             // one press is one action
        if (event != 3) keys.push_back(k);
    }
    termios old{};
#endif
    static void enter() { screenWrite("\x1b[?1049h\x1b[?25l\x1b[2J" KEYS_ON); }
    static void leave() { screenWrite(KEYS_OFF "\x1b[0m\x1b[?25h\x1b[?1049l"); }
};

static std::string bar(double x, int width, double redFrom = 2) {
    static const char* part[8] = {" ", "\u258F", "\u258E", "\u258D", "\u258C", "\u258B", "\u258A", "\u2589"};
    x = clampd(x, 0, 1);
    std::string s; const double cells = x * width; const int full = static_cast<int>(cells);
    for (int i = 0; i < width; ++i) {
        const double u = (i + 0.5) / width;
        s += u > redFrom ? "\x1b[38;5;196m" : (u > redFrom - 0.18 ? "\x1b[38;5;214m" : "\x1b[38;5;78m");
        if (i < full) s += "\u2588";
        else if (i == full) { s += "\x1b[48;5;236m"; s += part[static_cast<int>((cells - full) * 8)]; s += "\x1b[49m"; }
        else s += "\x1b[48;5;236m \x1b[49m";
    }
    return s + "\x1b[0m";
}

// Fills from the middle: right (cyan) when speeding up, left (amber) when braking. Full scale is 1.6 g.
static std::string gMeter(double g, int width) {
    const int mid = width / 2, n = static_cast<int>(std::lround(clampd(g / 1.6, -1, 1) * mid));
    std::string s;
    for (int i = 0; i < width; ++i) {
        s += i >= mid && i < mid + n ? "\x1b[48;5;44m" : (i < mid && i >= mid + n ? "\x1b[48;5;214m" : "\x1b[48;5;236m");
        s += i == mid ? "\u258F" : " ";
    }
    return s + "\x1b[0m";
}

// Terminal size, so the dashboard can refuse a window it cannot draw in (and use a wide one).
static void termSize(int& cols, int& rows) {
    cols = 80; rows = 24;
#if defined(_WIN32)
    CONSOLE_SCREEN_BUFFER_INFO info{};
    if (GetConsoleScreenBufferInfo(GetStdHandle(STD_OUTPUT_HANDLE), &info)) {
        cols = info.dwSize.X; rows = info.dwSize.Y;
    }
#else
    struct winsize ws{};
    if (ioctl(STDOUT_FILENO, TIOCGWINSZ, &ws) == 0 && ws.ws_col > 0) { cols = ws.ws_col; rows = ws.ws_row; }
#endif
}

// Plain-language family of an engine, for --list and --spec.
static std::string engineGroup(const EngineSpec& s) {
    if (s.propeller) return "Aircraft";
    if (s.kind == Kind::Rotary) return "Rotary";
    if (s.kind == Kind::TwoStroke) return s.mass < 450 ? "Motorcycle · two-stroke" : "Two-stroke";
    if (s.diesel) return "Diesel";
    const int n = static_cast<int>(s.cyl.size());
    int nb = 0;
    for (auto& c : s.cyl) nb = std::max(nb, c.bank + 1);
    if (s.mass < 450) return "Motorcycle";
    if (n == 16) return "W16";
    if (n == 12) return "V12";
    if (n == 10) return "V10";
    if (n == 9) return "Nine-cylinder";
    if (n == 8) return "V8";
    if (n == 6) return nb > 1 ? "V6 / flat-six" : "Straight-six";
    if (n == 5) return "Five-cylinder";
    if (n == 4) return "Four-cylinder";
    if (n == 3) return "Triple";
    if (n == 2) return "Twin";
    return "Single-cylinder";
}

// =============================================================================
//  11. THE INTERACTIVE PROGRAM
// =============================================================================

static std::atomic<bool> g_quit{false};

static int runInteractive(int startEngine = 0) {
    int termCols = 80, termRows = 24;
    termSize(termCols, termRows);
    if (termCols < 80 || termRows < 24) {
        std::fprintf(stderr, "This dashboard needs a terminal at least 80 x 24 (yours is %d x %d).\n"
                             "Wider is fine. Sound files still work: firing-order --render 1 out.wav 30\n", termCols, termRows);
        return 1;
    }
    const std::vector<EngineSpec> specs = makeEngines();
    Studio studio;

    // The audio thread owns the running engine. The screen thread hands it commands.
    std::mutex mx;                                       // protects the block below, held only briefly
    std::unique_ptr<Engine> incoming, outgoing;
    int cmdShift = 0; bool cmdIgnition = false, cmdCold = false, cmdAuto = false;
    Telemetry shown; std::vector<float> recorded; bool recording = false;
    std::atomic<double> thrCmd{0}, brakeCmd{0}, clutchCmd{0}, cpu{0};
    std::atomic<bool> autoOn{false}, autoGear{false}, traction{true}, tooFast{false}, crackleOn{true};
    std::atomic<int> valveMode{1};   // exhaust valve: 0 shut, 1 open, 2 automatic

    constexpr int ENGINES_PER_PAGE = 24;             // 8 rows x 3 columns; the rest of the screen is instruments
    const int pageCount = static_cast<int>((specs.size() + ENGINES_PER_PAGE - 1) / ENGINES_PER_PAGE);
    int current = std::max(0, std::min(startEngine, static_cast<int>(specs.size()) - 1));
    auto running = std::make_unique<Engine>(specs[current]);
    running->start();
    AutoDriver driver;
    double level = 0;

    // ---- race mode: a standing-start quarter mile against an AI car --------------------
    // The audio thread owns both engines and the race clock; the screen thread sends
    // commands (under mx) and reads the atomic race state for the dashboard.
    struct RaceMode { const char* name; double dist, reactLo, reactHi, shiftFrac, aiThr; };
    static const RaceMode RACE_MODES[] = {
        {"Quarter-mile",          402, 0.18, 0.53, 0.970, 1.00},
        {"Half-mile",             805, 0.18, 0.53, 0.970, 1.00},
        {"Standing kilometre",   1000, 0.18, 0.53, 0.970, 1.00},
        {"Quarter-mile \xc2\xb7 PRO",    402, 0.05, 0.18, 0.985, 1.00},
        {"Quarter-mile \xc2\xb7 ROOKIE", 402, 0.45, 0.85, 0.900, 0.88},
    };
    int raceModeIdx = 0;                               // screen thread; M cycles it
    Studio aiStudio;
    std::unique_ptr<Engine> aiRunning;
    std::vector<float> aiBuf;
    std::vector<float> aiRingL, aiRingR;              // rival Doppler delay line (continuous-rate read)
    double aiWritePos = 0, aiReadPos = 0, aiRate = 1;
    OnePole aiAirL, aiAirR;
    std::atomic<int> racePhase{0};                       // 0 none, 1 staging, 2 running, 3 finished
    std::atomic<double> raceElapsed{0}, raceClock{0}, raceDistP{0}, raceDistA{0}, playerET{0}, aiET{0};
    std::atomic<bool> raceFalse{false}, raceDraft{false};
    int aiCmd = -1, cmdRaceMode = 0; bool cmdRaceStart = false, cmdRaceAbort = false;   // under mx
    double peakG = 0;                                    // screen thread only, since this engine was chosen
    int aiIdx = -1;                                      // screen thread only (dashboard line)
    int aiSpecIdx = -1;                                  // audio thread's copy, set under mx
    double aiReact = 0.3; int lastLight = -1;            // audio thread only
    double raceFinish = 402, aiShiftFrac = 0.97, aiThr = 1.0;
    int aiModeIdx = 0;
    double beepT = 0, beepF = 0, beepPhase = 0;          // audio thread only
    double thumpEnv = 0, thumpPhase = 0;                   // sub-bass thump under each light
    double aiStageThr = 0.72, aiStageT = 0;                // the rival's rev blips while staging
    double pDrag = 1, aDrag = 1; bool wasDraft = false;    // slipstreaming
    double whooshT = 0; OnePole whooshA, whooshB;          // air rushing back on the pass
    double stingT = 0; bool stingWin = false; double stingPhase = 0;   // two notes at the flag
    Rng raceRng;                                         // audio thread only
    aiStudio.mic = 0; aiStudio.volume = 0.85;
    auto softClip = [](double v) { const double a = std::fabs(v); return a <= 0.9 ? v : (v < 0 ? -1 : 1) * (0.9 + 0.09 * std::tanh((a - 0.9) / 0.09)); };

    FillFn fill = [&](float* out, int frames) {
        const auto t0 = std::chrono::steady_clock::now();
        std::unique_ptr<Engine> next;
        {
            std::lock_guard<std::mutex> l(mx);
            if (incoming && !outgoing) next = std::move(incoming);
            if (cmdShift) { if (running->userShift(cmdShift) == Engine::Shift::TooFast) tooFast = true; cmdShift = 0; }
            if (cmdIgnition) { running->toggleIgnition(); cmdIgnition = false; }
            if (cmdCold) { running->coldStart(); cmdCold = false; }
            if (cmdAuto) { cmdAuto = false; driver.reset(); if (!autoOn) running->neutral(); }
            if (cmdRaceStart && !next) {
                cmdRaceStart = false; aiSpecIdx = aiCmd; aiModeIdx = cmdRaceMode;
                running = std::make_unique<Engine>(specs[current]); running->start();
                if (specs[current].gears > 1 && running->telemetry().gear == 0) running->userShift(+1);
                aiRunning = std::make_unique<Engine>(specs[aiSpecIdx]); aiRunning->start();
                if (specs[aiSpecIdx].gears > 1 && aiRunning->telemetry().gear == 0) aiRunning->userShift(+1);
                aiRunning->setAutomatic(false); aiRunning->setTraction(true); aiRunning->setCrackle(crackleOn); aiRunning->setValveMode(2);   // the rival's valve works for a living
                aiRingL.assign(65536, 0.0f); aiRingR.assign(65536, 0.0f);
                aiWritePos = 40000; aiReadPos = 40000 - 560; aiRate = 1;
                raceDistP = 0; raceDistA = 0; raceClock = 0; raceElapsed = 0; playerET = 0; aiET = 0; raceFalse = false;
                { const RaceMode& rm = RACE_MODES[aiModeIdx];
                  raceFinish = rm.dist; aiShiftFrac = rm.shiftFrac; aiThr = rm.aiThr;
                  aiReact = rm.reactLo + (rm.reactHi - rm.reactLo) * raceRng.uni(); }
                lastLight = -1; beepT = 0;
                thumpEnv = 0; aiStageThr = 0.72; aiStageT = 0; pDrag = aDrag = 1; wasDraft = false;
                whooshT = 0; stingT = 0; raceDraft.store(false);
                whooshA.set(2400); whooshB.set(300); running->setDragScale(1);
                racePhase = 1; level = 1;
            }
            if (cmdRaceAbort && !next) {
                cmdRaceAbort = false; aiRunning.reset(); racePhase = 0;
                running = std::make_unique<Engine>(specs[current]); running->start(); level = 1;
            }
        }
        if (autoOn) driver.drive(*running, frames / static_cast<double>(RATE));
        else { running->setThrottle(thrCmd); running->setBrake(brakeCmd); running->setClutch(clutchCmd); running->setAutomatic(autoGear); }
        running->setTraction(traction);
        running->setCrackle(crackleOn); running->setValveMode(valveMode);
        if (aiRunning) {
            const double rdt = frames / static_cast<double>(RATE);
            const Telemetry tp = running->telemetry(), ta = aiRunning->telemetry();
            if (racePhase == 1) {
                raceElapsed.store(raceElapsed.load() + rdt);
                const double te = raceElapsed;
                if ((te >= 0.6 && lastLight < 1) || (te >= 1.4 && lastLight < 2) || (te >= 2.2 && lastLight < 3)) { ++lastLight; beepF = 440; beepT = 0.15; thumpEnv = 0.20; }
                if (te >= 3.0) { racePhase = 2; raceClock = 0; beepF = 880; beepT = 0.4; thumpEnv = 0.42; }
                running->setBrake(1);                                        // transbrake: held until GO, so idle creep can't false-start you
                aiRunning->setClutch(0); aiRunning->setBrake(1);
                aiStageT -= rdt;   // the rival blips the throttle while staging - hear him in your right ear
                if (aiStageT <= 0) { aiStageThr = 0.48 + 0.47 * raceRng.uni(); aiStageT = 0.45 + 0.85 * raceRng.uni(); }
                aiRunning->setThrottle(aiStageThr);
                if (tp.kmh > 2.0) { raceFalse = true; racePhase = 3; aiRunning->setThrottle(0); }
            } else if (racePhase == 2) {
                raceClock.store(raceClock.load() + rdt);
                {   // slipstreaming: tuck in behind the other car and the air stops pushing back
                    const double gapNow = raceDistA.load() - raceDistP.load();
                    const bool pDraft = gapNow > 1.5 && gapNow < 20 && tp.kmh > 70;
                    const bool aDraft = gapNow < -1.5 && gapNow > -20 && ta.kmh > 70;
                    pDrag += ((pDraft ? 0.80 : 1.0) - pDrag) * 0.03;
                    aDrag += ((aDraft ? 0.80 : 1.0) - aDrag) * 0.03;
                    running->setDragScale(pDrag); aiRunning->setDragScale(aDrag);
                    raceDraft.store(pDraft);
                    if (wasDraft && !pDraft && tp.kmh > 70 && gapNow < 2.0) whooshT = 0.5;   // pulled out to pass: the air rushes back
                    wasDraft = pDraft;
                }
                if (raceClock.load() >= aiReact) {
                    aiRunning->setBrake(0); aiRunning->setThrottle(aiThr);
                    const EngineSpec& as = specs[aiSpecIdx];
                    if (!ta.shifting && ta.gear > 0 && ta.gear < as.gears && ta.rpm > as.redline * aiShiftFrac) aiRunning->shift(+1);
                }
                raceDistP.store(raceDistP.load() + tp.kmh / 3.6 * rdt);
                raceDistA.store(raceDistA.load() + ta.kmh / 3.6 * rdt);
                if (playerET == 0 && raceDistP.load() >= raceFinish) playerET = raceClock.load();
                if (aiET == 0 && raceDistA.load() >= raceFinish) aiET = raceClock.load();
                if ((playerET.load() > 0 && aiET.load() > 0) || raceClock.load() > 90) { racePhase = 3; aiRunning->setThrottle(0.25); if (playerET.load() > 0 && aiET.load() > 0) { stingWin = playerET.load() < aiET.load(); stingT = 0.0001; } }
            } else if (racePhase == 3 && !raceFalse) {
                running->setDragScale(1); aiRunning->setDragScale(1); raceDraft.store(false);
                aiRunning->setThrottle(playerET.load() > 0 ? 0.2 : 0.5);    // coast home once both are done
                raceDistA.store(raceDistA.load() + ta.kmh / 3.6 * rdt);
                if (aiET == 0 && raceDistA.load() >= raceFinish) aiET = raceClock.load();
            }
        }

        if (next) {                                       // fade the old engine out, the new one in
            studio.render(*running, out, frames, 1, 0);
            driver.reset();
            std::swap(running, next);
            std::lock_guard<std::mutex> l(mx);
            outgoing = std::move(next);                   // freed by the screen thread
            level = 0;
        } else {
            const double to = std::min(1.0, level + 0.12);
            studio.render(*running, out, frames, level, to); level = to;
        }
        if (aiRunning)   // racing: your car belts out of the left ear, the rival lives in the right - headphones keep them apart
            for (int n = 0; n < frames; ++n) out[2 * n + 1] *= 0.42f;
        if (aiRunning) {                                        // the rival, where the gap puts it
            if (static_cast<int>(aiBuf.size()) < frames * 2) aiBuf.resize(frames * 2);
            // The rival rendered raw, not through a microphone chain: no double low-pass and no
            // AGC pumping - clean and present. Distance below still laws his level and brightness.
            for (int n = 0; n < frames; ++n) {
                double msum = 0;
                for (int k = 0; k < 2; ++k) {
                    double a, b, c, d; aiRunning->step(a, b, c, d);
                    msum += 0.5 * (a + b) + 0.5 * c + 0.6 * d + 0.25 * aiRunning->road;
                }
                aiBuf[2 * n] = aiBuf[2 * n + 1] = static_cast<float>(msum * 0.11);   // raw channels run hot vs the mic chain; scale to sit beside the player's level
            }
            const double gap = raceDistA.load() - raceDistP.load(), dist = std::sqrt(gap * gap + 16.0);
            double g = std::min(1.0, 14.0 / dist);
            if (dist > 400) g *= clampd((600.0 - dist) / 200.0, 0, 1);
            const double fc = clampd(14000.0 * std::pow(6.0 / dist, 0.45), 1200, 12000) * (gap < 0 ? 0.85 : 1.0);   // behind you: exhaust points away, a touch duller
            aiAirL.set(fc, RATE); aiAirR.set(fc, RATE);
            const double gl = g * (gap >= 0 ? 0.45 : 0.18), gr = g * (gap >= 0 ? 0.95 : 1.0);   // ahead of you he leans toward centre; behind, full right ear
            {   // Doppler: continuous-rate delay, so the rival's pitch bends as the gap opens and closes
                const Telemetry tp2 = running->telemetry(), ta2 = aiRunning->telemetry();
                const double relV = (ta2.kmh - tp2.kmh) / 3.6 * (gap / dist);
                aiRate += (clampd(1.0 - relV / 343.0, 0.8, 1.3) - aiRate) * 0.1;
            }
            for (int n = 0; n < frames; ++n) {
                aiRingL[static_cast<size_t>(aiWritePos) & 65535] = aiBuf[2 * n];
                aiRingR[static_cast<size_t>(aiWritePos) & 65535] = aiBuf[2 * n + 1];
                ++aiWritePos;
                if (aiWritePos - aiReadPos < 64) aiReadPos = aiWritePos - 64;   // never lap the write head
                const long long i0 = static_cast<long long>(std::floor(aiReadPos));
                const double fr = aiReadPos - i0;
                const double sL = aiRingL[i0 & 65535] * (1 - fr) + aiRingL[(i0 + 1) & 65535] * fr;
                const double sR = aiRingR[i0 & 65535] * (1 - fr) + aiRingR[(i0 + 1) & 65535] * fr;
                aiReadPos += aiRate;
                out[2 * n]     = static_cast<float>(softClip(out[2 * n] + aiAirL.lp(sL) * gl));
                out[2 * n + 1] = static_cast<float>(softClip(out[2 * n + 1] + aiAirR.lp(sR) * gr));
            }
        }
        if (beepT > 0) {
            beepT -= frames / static_cast<double>(RATE);
            const double env = std::min(1.0, std::max(0.0, beepT * 6));
            for (int n = 0; n < frames; ++n) {
                beepPhase += 2 * PI * beepF / RATE;
                const float s = static_cast<float>(std::sin(beepPhase) * 0.10 * env);
                out[2 * n] = static_cast<float>(softClip(out[2 * n] + s)); out[2 * n + 1] = static_cast<float>(softClip(out[2 * n + 1] + s));
            }
        }
        {   // race presentation: sub thump on the lights, air whoosh on the pass, two notes at the flag
            const double dtF = frames / static_cast<double>(RATE);
            if (thumpEnv > 0.001) {
                thumpEnv *= std::exp(-dtF * 8.0);
                for (int n = 0; n < frames; ++n) {
                    thumpPhase += 2 * PI * 55.0 / RATE;
                    const float s = static_cast<float>(std::sin(thumpPhase) * thumpEnv);
                    out[2 * n] = static_cast<float>(softClip(out[2 * n] + s)); out[2 * n + 1] = static_cast<float>(softClip(out[2 * n + 1] + s));
                }
            }
            if (whooshT > 0) {
                whooshT -= dtF;
                const double e = whooshT > 0 ? std::sin(PI * (0.5 - whooshT) / 0.5) * 0.16 : 0;
                if (e > 0) for (int n = 0; n < frames; ++n) {
                    double w = whooshA.lp(raceRng.bi()); w -= whooshB.lp(w);
                    out[2 * n] = static_cast<float>(softClip(out[2 * n] + w * e)); out[2 * n + 1] = static_cast<float>(softClip(out[2 * n + 1] + w * e));
                }
            }
            if (stingT > 0 && stingT < 0.36) {
                stingT += dtF;
                const double f = stingWin ? (stingT < 0.16 ? 659.0 : 880.0) : (stingT < 0.16 ? 440.0 : 330.0);
                const double a = 0.07 * (1.0 - stingT / 0.36);
                for (int n = 0; n < frames; ++n) {
                    stingPhase += 2 * PI * f / RATE;
                    const float s = static_cast<float>(std::sin(stingPhase) * a);
                    out[2 * n] = static_cast<float>(softClip(out[2 * n] + s)); out[2 * n + 1] = static_cast<float>(softClip(out[2 * n + 1] + s));
                }
            }
        }
        const double used = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
        cpu = cpu * 0.95 + 0.05 * used / (frames / static_cast<double>(RATE));
        std::lock_guard<std::mutex> l(mx);
        shown = running->telemetry();
        if (recording) recorded.insert(recorded.end(), out, out + frames * 2);
    };

    AudioOut audio; std::string err;
    if (!audio.start(fill, err)) {
        std::fprintf(stderr, "Live sound is not available: %s.\n"
                             "You can still write sound files, for example:\n"
                             "    firing-order --render 1 muscle_v8.wav 30\n", err.c_str());
        return 1;
    }

    Console con; WavWriter wav; std::string note; int recCount = 0;
    double latched = 0, blip = 0; unsigned frame = 0;
    auto last = std::chrono::steady_clock::now(), start = last;
    double noteUntil = 0;

    while (!g_quit) {
        const auto now = std::chrono::steady_clock::now();
        const double dt = std::chrono::duration<double>(now - last).count(), T = std::chrono::duration<double>(now - start).count();
        last = now; blip -= dt;
        auto say = [&](const std::string& s) { note = s; noteUntil = T + 4; };

        int want = current;
        for (int k : con.poll()) {
            if (k >= 'A' && k <= 'Z') k += 32;
            if (k == 'q' || k == 3) g_quit = true;
            else if (k == 'w' || k == 's') { if (autoOn) { autoOn = false; say("Auto-drive off, you have the pedals"); } latched = 0; }
            else if (k >= '0' && k <= '9') { latched = k == '0' ? 0 : (k - '0') / 9.0; autoOn = false; }
            else if (k == ' ') { blip = 0.22; autoOn = false; }
            else if (k == KRight || k == 'n') want = (current + 1) % static_cast<int>(specs.size());
            else if (k == KPgDn || k == ']') { const int pg = (current / ENGINES_PER_PAGE + 1) % pageCount; want = pg * ENGINES_PER_PAGE; }
            else if (k == KPgUp || k == '[') { const int pg = (current / ENGINES_PER_PAGE + pageCount - 1) % pageCount; want = pg * ENGINES_PER_PAGE; }
            else if (k == KLeft || k == 'p')  want = (current + static_cast<int>(specs.size()) - 1) % static_cast<int>(specs.size());
            else if (k == 'x') { std::lock_guard<std::mutex> l(mx); cmdShift = 1; }
            else if (k == 'z') { std::lock_guard<std::mutex> l(mx); cmdShift = -1; }
            else if (k == 'e') { std::lock_guard<std::mutex> l(mx); cmdIgnition = true; }
            else if (k == 'a') { if (racePhase.load() == 0) { autoOn = !autoOn; std::lock_guard<std::mutex> l(mx); cmdAuto = true; } }
            else if (k == 'f') {
                const int rp = racePhase.load();
                if (rp == 1 || rp == 2) { std::lock_guard<std::mutex> l(mx); cmdRaceAbort = true; say("Race abandoned"); }
                else if (specs[current].propeller) say("Pick a car or bike to race");
                else {
                    static bool seeded = false;
                    if (!seeded) { seeded = true; std::srand(static_cast<unsigned>(std::chrono::steady_clock::now().time_since_epoch().count())); }
                    auto powerProxy = [](const EngineSpec& e) { return e.litres * e.redline * (e.blown != Blown::None ? 1.7 : 1.0) * (e.diesel ? 0.55 : 1.0); };   // diesels: big litres, short revs
                    const double mine = powerProxy(specs[current]);
                    int idx = current;
                    for (int t = 0; t < 400; ++t) {
                        const int c = std::rand() % static_cast<int>(specs.size());
                        if (c != current && !specs[c].propeller && !specs[c].flap && specs[c].gears > 1 &&
                            std::fabs(powerProxy(specs[c]) - mine) <= 0.38 * mine) { idx = c; break; }
                    }
                    if (idx == current)
                        while (idx == current || specs[idx].propeller || specs[idx].flap) idx = std::rand() % static_cast<int>(specs.size());
                    aiIdx = idx; autoOn = false; latched = 0;
                    { std::lock_guard<std::mutex> l(mx); aiCmd = idx; cmdRaceMode = raceModeIdx; cmdRaceStart = true; }
                    say("Race: floor the gas to build boost \xe2\x80\x94 the transbrake launches you at GO");
                }
            }
            else if (k == 'm') {
                if (racePhase.load() == 0 || racePhase.load() == 3) {
                    raceModeIdx = (raceModeIdx + 1) % 5;
                    char mb[96]; std::snprintf(mb, sizeof mb, "Race mode: %s (%.0f m)", RACE_MODES[raceModeIdx].name, RACE_MODES[raceModeIdx].dist);
                    say(mb);
                }
            }
            else if (k == 27) { if (racePhase.load() > 0) { std::lock_guard<std::mutex> l(mx); cmdRaceAbort = true; say("Race abandoned"); } }
            else if (k == 'g') { autoGear = !autoGear; say(autoGear ? "Automatic gearbox: just use the gas and brake" : "Manual gearbox: X shifts up, Z shifts down"); }
            else if (k == 't') { traction = !traction; say(traction ? "Traction control on" : "Traction control off: expect wheelspin"); }
            else if (k == 'k') {
                if (racePhase.load() == 0) {
                    autoOn = false; latched = 0; say("Cold start: the engine stops first");
                    std::lock_guard<std::mutex> l(mx); cmdCold = true;
                }
            }
            else if (k == 'j') { crackleOn = !crackleOn; say(crackleOn ? "Crackle pops on" : "Crackle pops off: just the exhaust note"); }
            else if (k == 'b') { valveMode = valveMode == 1 ? 0 : valveMode == 0 ? 2 : 1; say(valveMode == 0 ? "Exhaust valve shut: quiet cruise" : valveMode == 2 ? "Exhaust valve automatic: opens with the throttle" : "Exhaust valve open: full voice"); }
            else if (k == 'c') studio.mic = (studio.mic + 1) % 3;
            else if (k == '+' || k == '=') studio.volume = std::min(1.5, studio.volume + 0.1);
            else if (k == '-') studio.volume = std::max(0.0, studio.volume - 0.1);
            else if (k == 'r') {
                if (!wav.active()) {
                    std::string name;
                    do { name = "engine_recording_" + std::to_string(++recCount) + ".wav"; FILE* f = std::fopen(name.c_str(), "rb"); if (!f) break; std::fclose(f); } while (true);
                    if (wav.open(name)) { std::lock_guard<std::mutex> l(mx); recorded.clear(); recording = true; say("Recording to " + name); }
                    else say("Could not create a file in this folder");
                } else {
                    std::vector<float> rest; { std::lock_guard<std::mutex> l(mx); recording = false; rest.swap(recorded); }
                    wav.write(rest.data(), rest.size()); wav.close(); say("Recording saved: engine_recording_" + std::to_string(recCount) + ".wav");
                }
            }
        }
        if (want != current && racePhase.load() == 0) {
            current = want; latched = 0; peakG = 0;
            auto e = std::make_unique<Engine>(specs[current]); e->setCold(0); e->start();
            std::lock_guard<std::mutex> l(mx); incoming = std::move(e);
        }
        thrCmd = std::max({con.gasLevel(), latched, blip > 0 ? 0.85 : 0.0});
        brakeCmd = con.braking ? 0.85 : 0.0;
        clutchCmd = con.clutch ? 1.0 : 0.0;
        if (tooFast.exchange(false)) say("Too fast for that gear: it would over-rev the engine");

        Telemetry t; std::vector<float> rec; std::unique_ptr<Engine> dead; bool isRec;
        { std::lock_guard<std::mutex> l(mx); t = shown; rec.swap(recorded); dead = std::move(outgoing); isRec = recording; }
        dead.reset();
        if (wav.active() && !rec.empty()) wav.write(rec.data(), rec.size());

        std::this_thread::sleep_for(std::chrono::milliseconds(8));          // read keys often, draw less often
        if (++frame % 4) continue;

        // ---- draw ------------------------------------------------------------
        const EngineSpec& s = specs[current];
        const double scale = s.redline * 1.08;
        std::string o = "\x1b[H"; char line[320];
        auto put = [&](const std::string& x) { o += x + "\x1b[K\r\n"; };
        const int page = current / ENGINES_PER_PAGE;
        put("\x1b[1m  FIRING ORDER\x1b[0m\x1b[38;5;245m   simulated live, no samples\x1b[0m");
        {
            const int remain = static_cast<int>(specs.size()) - page * ENGINES_PER_PAGE;
            const int rows = (std::min(ENGINES_PER_PAGE, remain) + 2) / 3;
            for (int r = 0; r < rows; ++r) {
                std::string x = " ";
                for (int c = 0; c < 3; ++c) {
                    const int i = page * ENGINES_PER_PAGE + r + c * rows;
                    if (i >= static_cast<int>(specs.size()) || i >= (page + 1) * ENGINES_PER_PAGE) continue;
                    std::snprintf(line, sizeof line, i == current ? "\x1b[48;5;25;97m %2d %-20.20s \x1b[0m" : "\x1b[38;5;250m %2d %-20.20s \x1b[0m", i + 1, specs[i].name.c_str());
                    x += " "; x += line;
                }
                put(x);
            }
        }
        put("");
        put("  \x1b[38;5;245m" + s.blurb + "\x1b[0m");
        const bool shiftNow = t.gear > 0 && t.gear < s.gears && t.rpm > s.redline * (s.physical ? s.shiftUp - 0.04 : 0.93);
        std::snprintf(line, sizeof line, "  \x1b[1m%6.0f\x1b[0m rpm  ", t.rpm);
        put(line + bar(t.rpm / scale, 54, 1 / 1.08 - 0.03) +
            (t.limiter ? " \x1b[1;38;5;196mLIMIT\x1b[0m" : shiftNow ? " \x1b[1;38;5;78m\u25B2 SHIFT\x1b[0m" : ""));
        std::snprintf(line, sizeof line, "  %+6.2f g    ", std::fabs(t.g) < 0.005 ? 0.0 : t.g);
        o += line + gMeter(t.g, 54);
        if (std::fabs(t.g) > peakG) peakG = std::fabs(t.g);
        std::snprintf(line, sizeof line, " \x1b[38;5;245mpeak\x1b[0m %.2f", peakG);
        put(line);
        put("  gas   " + bar(t.throttle, 26) + "   brake " + bar(t.brake, 12) + "   clutch " + bar(1 - t.clutch, 8));
        std::string g = s.propeller ? "prop" : (t.gear == 0 ? "N" : std::to_string(t.gear));
        std::snprintf(line, sizeof line, "  gear \x1b[1m%-4s\x1b[0m  %3.0f km/h   %4.0f kW   %5.0f Nm   manifold %4.2f bar", g.c_str(), t.kmh, t.kw, t.nm, t.map * 1.013);
        put(line);
        std::snprintf(line, sizeof line, "  \x1b[38;5;245mgearbox\x1b[0m %s   \x1b[38;5;245mtraction\x1b[0m %s   \x1b[38;5;245mmic\x1b[0m %s   \x1b[38;5;245mvolume\x1b[0m %.0f%%",
                      s.propeller ? "none" : (autoOn ? "auto-drive" : autoGear ? "automatic" : "manual"), traction ? "on" : "off", micName(studio.mic), studio.volume * 100);
        put(line);
        std::string doing;
        if (t.launch) doing = "\x1b[1;38;5;214mlaunch control: let go of the brake\x1b[0m";
        else if (std::fabs(t.slip) > 0.3 && t.kmh > 1) doing = t.slip > 0 ? "\x1b[1;38;5;196mwheelspin\x1b[0m" : "\x1b[1;38;5;196mwheels locking\x1b[0m";
        else if (t.jake) doing = "\x1b[1;38;5;214mengine brake on\x1b[0m";
        else if (t.traction) doing = "\x1b[38;5;214mtraction control\x1b[0m";
        else if (t.clutchSlip) doing = "\x1b[38;5;245mclutch slipping\x1b[0m";
        {   // race status replaces the hint line while a race is on
            const int rp = racePhase.load();
            if (rp == 1) {
                const double te = raceElapsed.load();
                const char* lights = te < 0.6 ? "\u25CB\u25CB\u25CB" : te < 1.4 ? "\u25CF\u25CB\u25CB" : te < 2.2 ? "\u25CF\u25CF\u25CB" : "\u25CF\u25CF\u25CF";
                doing = "\x1b[1;38;5;214mRACE\x1b[0m vs " + specs[aiIdx].name + "  " + lights + "  transbrake held \xe2\x80\x94 floor the gas, GO launches you";
            } else if (rp == 2) {
                char rb[128];
                const double gap = raceDistA.load() - raceDistP.load();
                std::snprintf(rb, sizeof rb, "RACE \xc2\xb7 %s vs %s \xc2\xb7 %+0.0f m \xc2\xb7 %.2f s%s", RACE_MODES[raceModeIdx].name, specs[aiIdx].name.c_str(), gap, raceClock.load(), raceDraft.load() ? " \xc2\xb7 SLIPSTREAM" : "");
                doing = std::string(gap > 0 ? "\x1b[1;38;5;196m" : "\x1b[1;38;5;78m") + rb + "\x1b[0m";
            } else if (rp == 3) {
                if (raceFalse.load()) doing = "\x1b[1;38;5;196mFALSE START\x1b[0m  F to race again";
                else {
                    char rb[160];
                    const double pe = playerET.load(), ae = aiET.load();
                    const bool won = pe > 0 && (ae == 0 || pe < ae);
                    std::snprintf(rb, sizeof rb, "%s (%s) \xe2\x80\x94 you %.2f s \xc2\xb7 rival %.2f s \xc2\xb7 F again%s", won ? "YOU WIN" : "RIVAL WINS", RACE_MODES[raceModeIdx].name, pe, ae, (pe > 0 && ae > 0 && std::fabs(pe - ae) < 0.1) ? " \xc2\xb7 PHOTO FINISH" : "");
                    doing = std::string(won ? "\x1b[1;38;5;78m" : "\x1b[1;38;5;196m") + rb + "\x1b[0m";
                }
            }
        }
        std::snprintf(line, sizeof line, "  %s  %s  %s", t.running ? "\x1b[38;5;78mengine running\x1b[0m" : "\x1b[38;5;214mengine off (E to start)\x1b[0m",
                      isRec ? "\x1b[38;5;196m\u25CF recording\x1b[0m " : "", doing.c_str());
        put(line);
        put("");
        put("  \x1b[1mW\x1b[0m/\u2191 gas  \x1b[1mS\x1b[0m/\u2193 brake  \x1b[1mV\x1b[0m clutch  \x1b[1mSpace\x1b[0m blip  \x1b[1m0-9\x1b[0m hold throttle  \x1b[1mX\x1b[0m/\x1b[1mZ\x1b[0m gear up/down");
        put("  \x1b[1mG\x1b[0m automatic gearbox  \x1b[1mT\x1b[0m traction control  \x1b[1mE\x1b[0m ignition  \x1b[1mA\x1b[0m auto-drive");
        std::string keys = "  \x1b[1m\u2190 \u2192\x1b[0m engine  \x1b[1mK\x1b[0m cold start  \x1b[1mC\x1b[0m mic  \x1b[1mR\x1b[0m record  \x1b[1m+/-\x1b[0m volume  \x1b[1mQ\x1b[0m quit";
        if (pageCount > 1) {
            std::snprintf(line, sizeof line, "  \x1b[1m[ ]\x1b[0m page %d/%d", page + 1, pageCount);
            keys += line;
        }
        put(keys);
        std::string warn = cpu > 0.9 ? "This computer cannot keep up; build with optimisation (-O2)" : "";
        o += "  \x1b[38;5;214m" + (T < noteUntil ? note : warn) + "\x1b[0m\x1b[K\x1b[J";
        screenWrite(o);
    }
    audio.stop();
    if (wav.active()) { wav.write(recorded.data(), recorded.size()); wav.close(); }
    return 0;
}

// =============================================================================
//  12. MAIN
// =============================================================================

// The exhaust note must peak near the firing frequency its layout predicts, so a wrong
// firing order (or a typo in a new engine) fails the self-test instead of sounding subtly off.
static double firePeakHz(const std::vector<float>& x, double sr, double fExpect, bool& ok) {
    const int N = 32768;
    ok = false;
    if (static_cast<int>(x.size()) < N || fExpect < 5) return 0;
    const size_t start = x.size() / 4;
    std::vector<std::complex<double>> a(N);
    for (int i = 0; i < N; ++i)
        a[i] = x[start + i] * (0.5 - 0.5 * std::cos(2 * PI * i / (N - 1)));     // Hann window
    for (int i = 1, j = 0; i < N; ++i) {                                        // bit reversal
        int bit = N >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) std::swap(a[i], a[j]);
    }
    for (int len = 2; len <= N; len <<= 1) {
        const double ang = -2 * PI / len;
        const std::complex<double> wl(std::cos(ang), std::sin(ang));
        for (int i = 0; i < N; i += len) {
            std::complex<double> w(1, 0);
            for (int j = 0; j < len / 2; ++j) {
                const std::complex<double> u = a[i + j], v = a[i + j + len / 2] * w;
                a[i + j] = u + v; a[i + j + len / 2] = u - v; w *= wl;
            }
        }
    }
    std::vector<double> mag(N / 2);
    for (int i = 0; i < N / 2; ++i) mag[i] = std::abs(a[i]);
    auto binOf = [&](double f) { return static_cast<int>(f * N / sr); };
    std::vector<double> band;
    for (int i = binOf(20); i < binOf(3000) && i < N / 2; ++i) band.push_back(mag[i]);
    std::nth_element(band.begin(), band.begin() + band.size() / 2, band.end());
    const double median = band[band.size() / 2] + 1e-30;
    double f1 = 0, p1 = 0, f2 = 0, p2 = 0;
    auto probe = [&](double fc, double& fOut, double& promOut) {               // strongest peak near fc
        const int lo = std::max(2, binOf(fc * 0.78)), hi = std::min(N / 2 - 1, binOf(fc * 1.22));
        int best = lo;
        for (int i = lo; i <= hi; ++i) if (mag[i] > mag[best]) best = i;
        fOut = best * sr / N; promOut = mag[best] / median;
    };
    probe(fExpect, f1, p1);
    probe(2 * fExpect, f2, p2);                    // a strong second harmonic counts too (radials, twins)
    ok = p1 >= 3.0 || p2 >= 3.0;
    return f1;
}

// Runs every engine through a start, an idle and full throttle, and checks the results.
// Engines are independent, so each core takes the next one; lines print in list order.
static int selfTest(const std::vector<EngineSpec>& specs, int only = -1) {
    const size_t first = only >= 0 ? static_cast<size_t>(only) : 0, last = only >= 0 ? first + 1 : specs.size();
    std::atomic<size_t> nextEngine{first};
    std::atomic<int> failed{0};
    std::mutex printMx;
    std::vector<std::string> lines(last);
    size_t printed = first;                              // under printMx
    auto work = [&] {
      for (size_t ei; (ei = nextEngine++) < last;) {
        const EngineSpec& s = specs[ei];
        Engine e(s); Studio st; e.start();
        std::vector<float> buf(512 * 2);
        double idle = 0, top = 0, power = 0; int idleBlocks = 0; bool finite = true;
        std::vector<float> idleSamp;
        const int perSecond = RATE / 512;
        for (int b = 0; b < 15 * perSecond; ++b) {
            if (b == 11 * perSecond) e.setThrottle(1);
            st.render(e, buf.data(), 512);
            if (b >= 7 * perSecond && b < 11 * perSecond) { idle += e.rpm(); ++idleBlocks;
                for (int i = 0; i < 512; ++i) idleSamp.push_back(0.5f * (buf[2 * i] + buf[2 * i + 1])); }
            if (b >= 11 * perSecond) for (float x : buf) power += static_cast<double>(x) * x;
            top = std::max(top, e.rpm());
            for (float x : buf) if (!std::isfinite(x) || std::fabs(x) > 1.0f) finite = false;
        }
        idle /= idleBlocks;
        const double rms = std::sqrt(power / (4.0 * perSecond * 512 * 2));
        const double pulses = s.kind == Kind::TwoStroke ? static_cast<double>(s.cyl.size()) : s.cyl.size() / 2.0;
        bool fireOk = false;
        const double fireHz = firePeakHz(idleSamp, RATE, idle * pulses / 60.0, fireOk);
        const bool ok = finite && fireOk && std::fabs(idle - s.idle) < 0.12 * s.idle && rms > 0.03
                        && top > s.redline * (s.propeller ? 0.80 : 0.95) && top < s.redline * 1.05;
        if (!ok) ++failed;
        char line[256];
        std::snprintf(line, sizeof line, "%-4s %-22s idle %5.0f (target %5.0f)   top %6.0f (redline %6.0f)   loudness %.2f   fire %3.0f Hz\n",
                      ok ? "ok" : "FAIL", s.name.c_str(), idle, s.idle, top, s.redline, rms, fireHz);
        std::lock_guard<std::mutex> l(printMx);
        lines[ei] = line;
        while (printed < last && !lines[printed].empty()) std::fputs(lines[printed++].c_str(), stdout);
        std::fflush(stdout);
      }
    };
    std::vector<std::thread> pool;
    const size_t threads = std::min<size_t>(last - first, std::max(1u, std::thread::hardware_concurrency()));
    for (size_t i = 1; i < threads; ++i) pool.emplace_back(work);
    work();
    for (std::thread& th : pool) th.join();
    std::printf("%s\n", failed ? "Some engines failed." : "All engines passed.");
    return failed ? 1 : 0;
}

// Drives one automatic, away from the sound: full throttle through the gears, then to a stop in gear.
static bool gearboxTest(const EngineSpec& s) {
    Engine e(s); e.setCold(0); e.warmStart(); e.setAutomatic(true);
    double a, b, c, d, before = 0, dip = 1, low = 1e9, lastG = 0; int gear = 0, ups = 0; double since = 9;
    auto run = [&](double sec, double gas, double brk, auto&& each) {
        e.setThrottle(gas); e.setBrake(brk);
        for (long i = 0; i < static_cast<long>(sec * SR); ++i) { e.step(a, b, c, d); if (i % 96 == 0) each(e.telemetry()); }
    };
    run(7, 1, 0, [&](const Telemetry& t) {
        since += 0.001;
        if (t.gear > gear) { if (gear > 0) { ++ups; before = lastG; since = 0; } gear = t.gear; }
        if (since < 0.25 && before > 0.2) dip = std::min(dip, t.g / before);      // the push must not vanish mid-shift
        lastG = t.g;
    });
    run(12, 0, 0.6, [](const Telemetry&) {});
    run(4, 0, 0.6, [&](const Telemetry& t) { low = std::min(low, t.rpm); });
    const bool ok = ups >= 1 && dip > 0.6 && low > s.idle * 0.6 && e.telemetry().gear == 1;
    std::printf("%-4s %-22s %d upshifts, pull held %.0f%%, idles in gear at %.0f rpm or more\n", ok ? "ok" : "FAIL", s.name.c_str(), ups, dip * 100, low);
    return ok;
}

static std::string lowerOf(const std::string& x) {
    std::string y = x;
    for (char& c : y) if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    return y;
}
static bool textHas(const std::string& hay, const std::string& needle) {
    return lowerOf(hay).find(lowerOf(needle)) != std::string::npos;
}
static bool isNumberArg(const char* x) {
    if (!x || !*x) return false;
    for (const char* c = x; *c; ++c) if (*c < '0' || *c > '9') return false;
    return true;
}
// An engine argument is either its number or a unique piece of its name ("F20C", "hellcat").
static int findEngine(const std::vector<EngineSpec>& specs, const char* arg) {
    if (isNumberArg(arg)) {
        const int n = std::atoi(arg);
        return n >= 1 && n <= static_cast<int>(specs.size()) ? n - 1 : -1;
    }
    int found = -1, count = 0;
    for (size_t i = 0; i < specs.size(); ++i)
        if (textHas(specs[i].name, arg)) { found = static_cast<int>(i); ++count; }
    if (count != 1) {
        std::fprintf(stderr, count == 0 ? "No engine matches '%s'.\n" : "'%s' matches %d engines; be more specific:\n", arg, count);
        for (size_t i = 0; i < specs.size(); ++i)
            if (textHas(specs[i].name, arg)) std::fprintf(stderr, "  %2zu  %s\n", i + 1, specs[i].name.c_str());
        return -1;
    }
    return found;
}
static void printSpec(const EngineSpec& s) {
    std::printf("%s\n  %s · %s — %s\n", s.name.c_str(), engineGroup(s).c_str(), gearboxName(s), s.blurb.c_str());
    std::printf("  cylinders %zu (%s%s)  %.2f L  compression %.1f:1  bore/stroke %.2f\n",
                s.cyl.size(), s.diesel ? "diesel, " : s.kind == Kind::TwoStroke ? "two-stroke, " : s.kind == Kind::Rotary ? "rotary, " : "",
                s.propeller ? "propeller load" : "piston", s.litres, s.compression, s.boreStroke);
    std::printf("  idle %.0f rpm  redline %.0f rpm  inertia %.3f  friction x%.2f  breathing x%.2f\n",
                s.idle, s.redline, s.inertia, s.friction, s.breath);
    if (s.blown != Blown::None)
        std::printf("  boost %.2f bar (%s%s)\n", s.boostBar, s.blown == Blown::Turbo ? "turbo" : s.blown == Blown::Roots ? "Roots blower" : "centrifugal supercharger",
                    s.antilag > 0 ? ", anti-lag" : "");
    std::printf("  limiter %s  drive %s  %s", s.limitStyle == Limit::Spark ? "spark cut" : s.limitStyle == Limit::Fuel ? "fuel cut" : "soft",
                s.drive == Drive::Rear ? "rear" : s.drive == Drive::Front ? "front" : "all", s.propeller ? "propeller\n" : "");
    if (!s.propeller) {
        std::printf("  gears %d (%.0f kg, %.0f km/h top)\n", s.gears, s.mass, s.vmax);
        if (!s.ratios.empty()) {
            std::printf("  ratios");
            for (double r : s.ratios) std::printf(" %.3f", r);
            std::printf("\n");
        }
    }
    if (s.vvt > 0) std::printf("  cam phaser %.0f degrees\n", s.vvt);
    if (s.vtecAt > 0) std::printf("  two-stage cam above %.0f rpm\n", s.vtecAt);
    if (s.deact) std::printf("  cylinder deactivation at light cruise\n");
    if (s.converter) std::printf("  torque converter with lock-up\n");
    if (s.launchCtl && s.physical && s.launchTarget > 0) std::printf("  launch control at %.0f rpm\n", s.launchTarget);
    else if (s.launchCtl) std::printf("  launch control at %.0f%% of the rev range\n", s.launchAt * 100);
    if (s.jake) std::printf("  compression-release engine brake\n");
    if (s.physical) {
        if (!s.engineCode.empty()) std::printf("  engine code %s\n", s.engineCode.c_str());
        if (!s.firingOrder.empty()) std::printf("  firing order %s\n", s.firingOrder.c_str());
        if (s.bore > 0 && s.stroke > 0) std::printf("  bore/stroke %.1f x %.1f mm\n", s.bore, s.stroke);
        if (s.powerHp > 0 || s.torqueNm > 0) std::printf("  rated %.0f hp @ %.0f rpm / %.0f Nm @ %.0f rpm\n", s.powerHp, s.powerRpm, s.torqueNm, s.torqueRpm);
        if (!s.induction.empty()) std::printf("  induction %s\n", s.induction.c_str());
        if (!s.exhaustCharacter.empty()) std::printf("  exhaust %s\n", s.exhaustCharacter.c_str());
        if (s.finalDrive > 0) std::printf("  final drive %.3f  rolling circumference %.2f m  transfer %.3f%s\n", s.finalDrive, s.tire, s.transfer, s.transferIncluded ? " (included in final)" : "");
        if (!s.finalRatios.empty()) {
            std::printf("  final by gear");
            for (size_t i = 0; i < s.finalRatios.size(); ++i) std::printf(" %zu:%.3f", i + 1, s.finalRatios[i]);
            std::printf("\n");
        }
        if (!s.gearboxCode.empty()) std::printf("  gearbox %s\n", s.gearboxCode.c_str());
        if (s.limiterHz > 0) std::printf("  limiter %.0f rpm  %.0f Hz  %.0f%% duty\n", s.limiterRpm > 0 ? s.limiterRpm : s.redline, s.limiterHz, s.limiterDuty * 100);
    }
}

static int usage(int code) {
    std::puts("firing-order                                   live, interactive\n"
              "firing-order --engine <n|name>                 live, starting at that engine\n"
              "firing-order --list [text]                     list engines (optionally only those matching text)\n"
              "firing-order --find <text>                     find engines by name text\n"
              "firing-order --spec <n|name>                   print one engine's specification\n"
              "firing-order --render <n|name> <file.wav> [sec] [mic]    write one engine (mic: 0 outside, 1 engine bay, 2 cabin)\n"
              "firing-order --driveby <n|name> <file.wav> [sec]    roadside recording: the car passes a fixed mic\n"
              "firing-order --render-all <folder> [sec]       write every engine\n"
              "firing-order --test [n|name]                   check engines on this computer\n"
              "firing-order --version");
    return code;
}

int main(int argc, char** argv) {
    flushDenormals();
#if defined(_WIN32)
    SetConsoleOutputCP(65001);
#else
    signal(SIGINT, [](int) { g_quit = true; }); signal(SIGTERM, [](int) { g_quit = true; });
#endif
    if (argc < 2) return runInteractive();
    const std::string cmd = argv[1];
    const auto specs = makeEngines();
    if (cmd == "--list" || cmd == "--find") {
        const char* filter = cmd == "--find" ? (argc > 2 ? argv[2] : "") : (argc > 2 ? argv[2] : nullptr);
        if (cmd == "--find" && argc < 3) return usage(1);
        int shown = 0;
        for (size_t i = 0; i < specs.size(); ++i) {
            if (filter && *filter && !textHas(specs[i].name + " " + specs[i].blurb + " " + engineGroup(specs[i]), filter)) continue;
            std::printf("%2zu  %-22s %s\n", i + 1, specs[i].name.c_str(), specs[i].blurb.c_str());
            ++shown;
        }
        if (cmd == "--find" && shown == 0) { std::printf("No engine matches '%s'.\n", argv[2]); return 1; }
        return 0;
    }
    if (cmd == "--spec" && argc >= 3) {
        const int idx = findEngine(specs, argv[2]);
        if (idx < 0) return 1;
        printSpec(specs[idx]);
        return 0;
    }
    if (cmd == "--engine" && argc >= 3) {
        const int idx = findEngine(specs, argv[2]);
        if (idx < 0) return 1;
        return runInteractive(idx);
    }
    if ((cmd == "--render" || cmd == "--trace") && argc >= 4) {
        const int idx = findEngine(specs, argv[2]);
        if (idx < 0) { if (isNumberArg(argv[2])) std::fprintf(stderr, "Engine number must be 1 to %zu\n", specs.size()); return 1; }
        const int n = idx + 1;
        const double sec = argc > 4 ? clampd(std::atof(argv[4]), 0.5, 3600) : 30;
        const int mic = argc > 5 ? static_cast<int>(clampd(std::atoi(argv[5]), 0, 2)) : 0;
        return renderFile(specs[n - 1], argv[3], sec, mic, cmd == "--trace") ? 0 : 1;
    }
    if (cmd == "--driveby" && argc >= 4) {
        const int idx = findEngine(specs, argv[2]);
        if (idx < 0) { if (isNumberArg(argv[2])) std::fprintf(stderr, "Engine number must be 1 to %zu\n", specs.size()); return 1; }
        const double sec = argc > 4 ? clampd(std::atof(argv[4]), 0.5, 3600) : 20;
        return renderDriveBy(specs[idx], argv[3], sec) ? 0 : 1;
    }
    if (cmd == "--render-all" && argc >= 3) {
        std::error_code ec; std::filesystem::create_directories(argv[2], ec);     // a failure shows up when writing
        const double sec = argc > 3 ? clampd(std::atof(argv[3]), 0.5, 3600) : 30;
        for (size_t i = 0; i < specs.size(); ++i) {
            char num[24]; std::snprintf(num, sizeof num, "%02d_", static_cast<int>(i + 1));
            std::string f = specs[i].name; for (char& c : f) if (c == ' ') c = '_';
            if (!renderFile(specs[i], std::string(argv[2]) + "/" + num + f + ".wav", sec)) return 1;
        }
        return 0;
    }
    if (cmd == "--test") {
        if (argc >= 3) { const int idx = findEngine(specs, argv[2]); if (idx < 0) return 1; return selfTest(specs, idx); }
        int rc = selfTest(specs);
        for (const EngineSpec& s : specs) if (s.name == "Challenger Hellcat" || s.name == "Aristo 2JZ V300" || s.name == "Cummins 6.7") if (!gearboxTest(s)) rc = 1;
        return rc;
    }
    if (cmd == "--version") { std::puts("firing-order 1.3.0"); return 0; }
    return usage(cmd == "--help" || cmd == "-h" ? 0 : 1);
}
