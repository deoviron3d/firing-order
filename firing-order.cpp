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
#include <fstream>
#include <functional>
#include <map>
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

// What a race adds to the sound: the rival beside you, the lights, the pass and the flag.
class RaceSound {
public:
    void reset() {
        ring.assign(65536, 0.0f); writeAt = 40000; readAt = 40000 - 560; rate = 1;
        beepT = thump = whooshT = stingT = 0; whooshA.set(2400, RATE); whooshB.set(300, RATE);
    }
    void play(DragRace::Cue c) {
        using Cue = DragRace::Cue;
        if (c == Cue::Amber) { beepF = 440; beepT = 0.15; thump = 0.20; }
        else if (c == Cue::Green) { beepF = 880; beepT = 0.4; thump = 0.42; }
        else if (c == Cue::Foul) { beepF = 165; beepT = 0.7; thump = 0.30; }
        else if (c == Cue::Pass) whooshT = 0.5;
        else if (c == Cue::Win || c == Cue::Lose) { win = c == Cue::Win; stingT = 1e-4; }
    }
    // Mixes the rival into out. gap: metres he is ahead of you.
    void mix(Engine& me, Engine& him, double gap, float* out, int frames) {
        const double dist = std::sqrt(gap * gap + 16.0);
        if (dist > 60) him.setFar(true); else if (dist < 45) him.setFar(false);
        double g = std::min(1.0, 14.0 / dist);
        if (dist > 400) g *= clampd((600.0 - dist) / 200.0, 0, 1);
        air.set(clampd(14000.0 * std::pow(6.0 / dist, 0.45), 1200, 12000) * (gap < 0 ? 0.85 : 1.0), RATE);   // behind you: a touch duller
        // You belt out of the left ear, he lives in the right; ahead of you he leans toward the centre.
        const double gl = g * (gap >= 0 ? 0.45 : 0.18), gr = g * (gap >= 0 ? 0.95 : 1.0);
        const double relV = (him.telemetry().kmh - me.telemetry().kmh) / 3.6 * (gap / dist);
        rate += (clampd(1.0 - relV / 343.0, 0.8, 1.3) - rate) * 0.1;                                          // Doppler
        for (int n = 0; n < frames; ++n) {
            double sum = 0;                                                                                  // raw, not through a microphone chain: clean and present
            for (int k = 0; k < 2; ++k) { double a, b, c, d; him.step(a, b, c, d); sum += 0.5 * (a + b) + 0.5 * c + 0.6 * d + 0.25 * him.road; }
            ring[static_cast<size_t>(writeAt) & 65535] = static_cast<float>(sum * 0.11);
            ++writeAt;
            if (writeAt - readAt < 64) readAt = writeAt - 64;
            const long long i = static_cast<long long>(std::floor(readAt));
            const double f = readAt - static_cast<double>(i), y = air.lp(ring[i & 65535] * (1 - f) + ring[(i + 1) & 65535] * f);
            readAt += rate;
            out[2 * n] = clip(out[2 * n] + y * gl); out[2 * n + 1] = clip(out[2 * n + 1] * 0.42 + y * gr);
        }
    }
    void effects(float* out, int frames) {
        const double dt = frames / static_cast<double>(RATE);
        if (beepT > 0) { beepT -= dt; tone(out, frames, beepF, 0.10 * clampd(beepT * 6, 0, 1), beepPh); }
        if (thump > 0.001) { thump *= std::exp(-dt * 8.0); tone(out, frames, 55, thump, thumpPh); }
        if (whooshT > 0) {
            whooshT -= dt;
            const double e = whooshT > 0 ? std::sin(PI * (0.5 - whooshT) / 0.5) * 0.16 : 0;
            for (int n = 0; n < frames && e > 0; ++n) {
                double w = whooshA.lp(rng.bi()); w -= whooshB.lp(w);
                out[2 * n] = clip(out[2 * n] + w * e); out[2 * n + 1] = clip(out[2 * n + 1] + w * e);
            }
        }
        if (stingT > 0) {                                                                                    // three notes up for a win, two down for a loss
            static const double up[] = {523, 659, 880}, down[] = {440, 330, 330};
            stingT += dt;
            if (stingT > 0.66) stingT = 0;
            else tone(out, frames, (win ? up : down)[stingT < 0.16 ? 0 : stingT < 0.32 ? 1 : 2], 0.08 * (1 - stingT / 0.66), stingPh);
        }
    }
private:
    std::vector<float> ring;
    double writeAt = 0, readAt = 0, rate = 1, beepT = 0, beepF = 440, beepPh = 0, thump = 0, thumpPh = 0, whooshT = 0, stingT = 0, stingPh = 0;
    bool win = false;
    OnePole air, whooshA, whooshB; Rng rng;
    static float clip(double v) { const double a = std::fabs(v); return static_cast<float>(a <= 0.9 ? v : (v < 0 ? -1 : 1) * (0.9 + 0.09 * std::tanh((a - 0.9) / 0.09))); }
    static void tone(float* out, int frames, double hz, double amp, double& ph) {
        for (int n = 0; n < frames; ++n) {
            ph += 2 * PI * hz / RATE; if (ph > 2 * PI) ph -= 2 * PI;
            const double s = std::sin(ph) * amp;
            out[2 * n] = clip(out[2 * n] + s); out[2 * n + 1] = clip(out[2 * n + 1] + s);
        }
    }
};

// A fair fight: a random car whose estimated quarter-mile is close to yours times pace.
static int pickRival(const std::vector<EngineSpec>& specs, int me, double pace, Rng& rng) {
    const double want = raceEstimate(specs[me]) * pace; int best = -1; double bestOff = 1e9;
    for (double window : {0.03, 0.08}) {
        std::vector<int> fair;
        for (int i = 0; i < static_cast<int>(specs.size()); ++i) {
            if (i == me || !raceable(specs[i])) continue;
            const double off = std::fabs(raceEstimate(specs[i]) / want - 1);
            if (off <= window) fair.push_back(i);
            if (off < bestOff) { bestOff = off; best = i; }
        }
        if (fair.size() >= 3) return fair[static_cast<size_t>(rng.uni() * static_cast<double>(fair.size()))];
    }
    return best;
}
static std::unique_ptr<Engine> raceCar(const EngineSpec& s) {
    auto e = std::make_unique<Engine>(s); e->setCold(0); e->warmStart(); e->userShift(+1);
    return e;
}

// The rival's memory: what he knows about each car, kept in a small text file, and the thread he practises on.
class Garage {
public:
    Garage() {
        namespace fs = std::filesystem;
#if defined(_WIN32)
        const char* base = std::getenv("APPDATA"); fs::path dir = base ? fs::path(base) : fs::path();
#else
        const char* base = std::getenv("XDG_DATA_HOME"); const char* home = std::getenv("HOME");
        fs::path dir = base && *base ? fs::path(base) : home && *home ? fs::path(home) / ".local" / "share" : fs::path();
#endif
        if (dir.empty()) return;                                    // nowhere to write: he forgets when you quit
        file = dir / "firing-order" / "rival.txt";
        std::ifstream in(file); std::string line;
        while (std::getline(in, line)) {
            const size_t bar = line.find('|'); if (bar == std::string::npos) continue;
            Habits h; if (std::sscanf(line.c_str() + bar + 1, "%d %lf %lf %lf %lf", &h.runs, &h.launch, &h.shift, &h.feet, &h.best) != 5) continue;
            h.tidy(); cars[line.substr(0, bar)] = h;
        }
    }
    ~Garage() { rest(); }
    Garage(const Garage&) = delete;
    Garage& operator=(const Garage&) = delete;

    Habits get(const std::string& car) { std::lock_guard<std::mutex> l(m); const auto it = cars.find(car); return it == cars.end() ? Habits{} : it->second; }
    void put(const std::string& car, const Habits& h) { std::lock_guard<std::mutex> l(m); cars[car] = h; save(); }
    std::string text() { std::lock_guard<std::mutex> l(m); return words; }
    void rest() { quit = true; if (worker.joinable()) worker.join(); quit = false; }
    // A few runs while nobody is racing.
    void practise(const EngineSpec& spec, uint32_t seed) {
        rest(); { std::lock_guard<std::mutex> l(m); words.clear(); }
        const Habits from = get(spec.name);
        worker = std::thread([this, spec, from, seed] {
            flushDenormals(); Practice p; p.start(from, spec, seed);
            for (int run = 0; run < 10; ++run) {
                { std::lock_guard<std::mutex> l(m); words = trying(p, spec); }
                Engine car(spec, false); car.setCold(0); car.warmStart(); car.userShift(+1);
                while (!p.step(car, 0.05)) if (quit) return;
                std::lock_guard<std::mutex> l(m); cars[spec.name] = p.best; save();
            }
            std::lock_guard<std::mutex> l(m); words = "ready";
        });
    }
    static std::string knows(const Habits& h) {
        if (h.runs <= 0) return "new to this car";
        char b[64]; std::snprintf(b, sizeof b, h.runs == 1 ? "%d run" : "%d runs", h.runs); std::string x = b;
        if (h.best > 0) { std::snprintf(b, sizeof b, " \u00B7 best %.2f s", h.best); x += b; }
        return x;
    }

private:
    std::filesystem::path file; std::map<std::string, Habits> cars; std::string words;
    std::mutex m; std::thread worker; std::atomic<bool> quit{false};

    static std::string trying(const Practice& p, const EngineSpec& s) {
        char b[64];
        if (p.trying == 0) std::snprintf(b, sizeof b, "learning: launch %.0f rpm", p.rpm(s));
        else if (p.trying == 1) std::snprintf(b, sizeof b, "learning: shift at %.0f rpm", p.rpm(s));
        else std::snprintf(b, sizeof b, "%s", p.trying == 2 ? "learning: wheelspin" : "warming up");
        return b;
    }
    void save() {                                                   // m is held
        if (file.empty()) return;
        std::error_code ec; std::filesystem::create_directories(file.parent_path(), ec);
        const std::filesystem::path part = file.string() + ".part";
        {
            std::ofstream out(part, std::ios::trunc); char b[160];
            for (const auto& c : cars) { std::snprintf(b, sizeof b, "%d %.4f %.4f %.4f %.3f", c.second.runs, c.second.launch, c.second.shift, c.second.feet, c.second.best); out << c.first << '|' << b << '\n'; }
            if (!out.flush()) return;
        }
        std::filesystem::rename(part, file, ec);
    }
};
static const char* faultName(DragRace::Fault f) {
    using F = DragRace::Fault;
    return f == F::Bog ? "bogged" : f == F::Spin ? "spun" : f == F::MissedShift ? "missed a gear" : f == F::RedLight ? "red light" : f == F::Lift ? "gave up" : "";
}

// Writes a whole race to a file: you against a rival, launched with a good but human reaction.
static bool renderRace(const std::vector<EngineSpec>& specs, int me, int rival, const std::string& path) {
    if (!raceable(specs[me]) || (rival >= 0 && !raceable(specs[rival]))) { std::fprintf(stderr, "Pick cars or bikes that can race.\n"); return false; }
    Rng rng; rng.s = 7919u * static_cast<uint32_t>(me + 1);
    if (rival < 0) rival = pickRival(specs, me, 1.0, rng);
    WavWriter w; if (!w.open(path)) { std::fprintf(stderr, "Cannot write %s\n", path.c_str()); return false; }
    auto a = raceCar(specs[me]), b = raceCar(specs[rival]);
    Studio st; st.volume = 0.85; RaceSound snd; snd.reset(); DragRace race; race.start(402.336, 1, rng.next());
    const int block = 256; std::vector<float> buf(block * 2); double tail = 2.5;
    while (tail > 0) {
        const DragRace::View& v = race.v;
        const bool done = v.phase == DragRace::Phase::Done;
        if (done) tail -= block / static_cast<double>(RATE);
        a->setAutomatic(true); a->setThrottle(done ? 0 : 1); a->setBrake(done ? 0.3 : 0);
        if (v.phase == DragRace::Phase::Running && v.clock > 0.21) race.launch();
        race.tick(*a, *b, block / static_cast<double>(RATE), false); snd.play(race.takeCue());
        const double fade = clampd(tail, 0, 1);
        st.render(*a, buf.data(), block, fade, fade); snd.mix(*a, *b, v.rival.metres - v.me.metres, buf.data(), block); snd.effects(buf.data(), block);
        w.write(buf.data(), buf.size());
    }
    w.close();
    const DragRace::View& v = race.v; const char* f = faultName(v.fault);
    std::printf("%s %.3f s @ %.0f km/h  vs  %s %.3f s @ %.0f km/h%s%s   %s -> %s\n", specs[me].name.c_str(), v.me.et(), v.me.trap,
                specs[rival].name.c_str(), v.rival.et(), v.rival.trap, *f ? ", " : "", f, v.won ? "win" : "loss", path.c_str());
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

// The five lines the race takes over from the key help: status, two lanes, splits, keys.
static std::vector<std::string> raceScreen(const DragRace::View& v, const char* mode, const std::string& rivalName, int streak, bool best, double behind, double now) {
    using Phase = DragRace::Phase; using Rate = DragRace::Rate;
    const std::string grey = "\x1b[38;5;245m", green = "\x1b[1;38;5;78m", amber = "\x1b[1;38;5;214m", red = "\x1b[1;38;5;196m", off = "\x1b[0m";
    char b[200]; std::vector<std::string> out;
    const double gap = v.rival.metres - v.me.metres; const char* fault = faultName(v.fault);
    std::string status;
    if (v.phase == Phase::Staging) {
        for (int i = 1; i <= 3; ++i) status += v.lights >= i ? amber + "\u25CF " + off : grey + "\u25CB " + off;
        status += grey + "\u25CB" + off + (v.lights ? "  wait for green..." : "  staged: build the revs with W or 1-9");
    } else if (v.phase == Phase::Running && v.me.react < 0) {
        status = green + "\u25CF\u25CF\u25CF\u25CF  GO! GO! GO!  hit SPACE" + off;
    } else if (v.phase == Phase::Running) {
        std::snprintf(b, sizeof b, "%6.2f s  %s %.0f m", v.clock, gap > 0 ? "behind by" : "ahead by", std::fabs(gap));
        status = (gap > 0 ? amber : green) + b + off;
        if (v.rateAge < 1.3) status += v.rate == Rate::Perfect ? "  " + green + "PERFECT SHIFT" + off : v.rate == Rate::Late ? "  " + red + "LATE: on the limiter" + off : "  " + amber + "SHORT SHIFT" + off;
        else if (v.draft) status += "  " + green + "SLIPSTREAM" + off;
        else if (*fault && v.clock < 9) status += grey + "  rival " + fault + off;
    } else if (v.foul) {
        std::snprintf(b, sizeof b, "RED LIGHT  you left %.3f s too soon", std::max(0.0, -v.clock)); status = red + b + off;
    } else {
        const double margin = std::fabs(v.me.line - v.rival.line);
        if (v.me.line > 0 && v.rival.line > 0) std::snprintf(b, sizeof b, "%s by %.3f s%s", v.won ? "YOU WIN" : "RIVAL WINS", margin, v.holeshot ? ", on the holeshot" : margin < 0.05 ? ", photo finish" : "");
        else std::snprintf(b, sizeof b, "%s", v.won ? "YOU WIN" : "RIVAL WINS");
        status = (v.won ? green : amber) + b + off;
        if (*fault) status += grey + "  rival " + fault + off;
        if (streak > 1) { std::snprintf(b, sizeof b, "  %d in a row", streak); status += green + b + off; }
    }
    out.push_back("  " + status);

    auto lane = [&](const char* who, const DragRace::Car& c, const std::string& colour) {
        if (v.phase == Phase::Done && !v.foul) {                                 // the time slip
            char et[24]; if (c.line > 0) std::snprintf(et, sizeof et, "%.3f s", c.et()); else std::snprintf(et, sizeof et, "no time");
            std::snprintf(b, sizeof b, "%-6s reaction %5.3f  60 ft %4.2f  1/8 %5.2f  ", who, c.react, c.ft60, c.eighth);
            const std::string head = colour + b + off; char tail[64];
            std::snprintf(tail, sizeof tail, "\x1b[1m%8s\x1b[0m @ %3.0f km/h", et, c.trap);
            return "  " + head + tail;
        }
        const int width = 52, at = static_cast<int>(clampd(c.metres / v.metres, 0, 1) * (width - 1));
        std::string x = "  " + colour; std::snprintf(b, sizeof b, "%-6s", who); x += b;
        for (int i = 0; i < at; ++i) x += "\u2501";
        x += "\u25B6" + off + grey;
        for (int i = at + 1; i < width; ++i) x += i == width / 2 ? "\u253C" : "\u2500";
        std::snprintf(b, sizeof b, "\u2503%s %4.0f m", off.c_str(), std::min(c.metres, v.metres)); return x + b;
    };
    out.push_back(lane("YOU", v.me, green)); out.push_back(lane("RIVAL", v.rival, amber));
    std::snprintf(b, sizeof b, "  %s vs %s", mode, rivalName.c_str()); std::string info = grey + b + off;
    if (v.shifts) { std::snprintf(b, sizeof b, "  %d of %d shifts perfect", v.perfect, v.shifts); info += b; }
    if (best && std::fmod(now, 0.8) < 0.55) info += "  " + green + "NEW BEST" + off;
    else if (behind > 0) { std::snprintf(b, sizeof b, "  +%.2f to best", behind); info += b; }
    out.push_back(info);
    out.push_back(v.phase == Phase::Done ? "  \x1b[1mF\x1b[0m new rival  \x1b[1mY\x1b[0m rematch  \x1b[1mM\x1b[0m mode  \x1b[1mEsc\x1b[0m back to driving"
                                         : "  \x1b[1mSpace\x1b[0m launch  \x1b[1mW\x1b[0m gas  \x1b[1mX\x1b[0m shift up  \x1b[1mG\x1b[0m auto gearbox  \x1b[1mEsc\x1b[0m give up");
    return out;
}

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

    // ---- race mode ----------------------------------------------------------------------
    // The audio thread owns both cars, the clock and the race sounds. The screen thread sends
    // commands and reads a copy of the race, both under mx.
    using Phase = DragRace::Phase;
    std::unique_ptr<Engine> rivalIn, rivalOut, carIn;    // under mx: built and freed by the screen thread
    double cmdMetres = 402.336; int cmdSkill = 1; uint32_t cmdSeed = 1; bool cmdRace = false, cmdRaceStop = false, cmdAgain = false, cmdLaunch = false;
    Habits cmdHabits, learned;                            // to and from the rival's memory
    DragRace::View raceShown;
    DragRace race; RaceSound raceSound; std::unique_ptr<Engine> rival;       // audio thread only
    int raceModeIdx = 0, rivalIdx = -1, ladder = 0, streak = 0;              // from here on: screen thread only
    bool raceScored = true, newBest = false; double offBest = 0; Garage garage;
    std::map<std::pair<int, int>, double> bestET;        // engine and distance to best time this session
    Rng pickRng; pickRng.s = static_cast<uint32_t>(std::chrono::steady_clock::now().time_since_epoch().count()) | 1u;
    double peakG = 0;                                    // since this engine was chosen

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
            if (cmdRace && !next && !outgoing && !rivalOut) {
                cmdRace = false; cmdLaunch = false;
                outgoing = std::move(running); running = std::move(carIn);
                rivalOut = std::move(rival); rival = std::move(rivalIn);
                race.know(cmdHabits); race.start(cmdMetres, cmdSkill, cmdSeed, cmdAgain); raceSound.reset(); level = 0;
            }
            if (cmdRaceStop && !rivalOut) { cmdRaceStop = false; rivalOut = std::move(rival); race.stop(); running->setLine(false); running->setDragScale(1); }
            if (cmdLaunch) { cmdLaunch = false; race.launch(); }
        }
        if (autoOn) driver.drive(*running, frames / static_cast<double>(RATE));
        else { running->setThrottle(thrCmd); running->setBrake(brakeCmd); running->setClutch(clutchCmd); running->setAutomatic(autoGear); }
        running->setTraction(traction);
        running->setCrackle(crackleOn); running->setValveMode(valveMode);
        if (rival) { rival->setCrackle(crackleOn); rival->setValveMode(2); race.tick(*running, *rival, frames / static_cast<double>(RATE), !autoGear); raceSound.play(race.takeCue()); }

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
        if (rival) { raceSound.mix(*running, *rival, race.v.rival.metres - race.v.me.metres, out, frames); raceSound.effects(out, frames); }
        const double used = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
        cpu = cpu * 0.95 + 0.05 * used / (frames / static_cast<double>(RATE));
        std::lock_guard<std::mutex> l(mx);
        shown = running->telemetry(); raceShown = race.v; learned = race.known();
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
        Phase rp; { std::lock_guard<std::mutex> l(mx); rp = cmdRace ? Phase::Staging : raceShown.phase; }
        const bool racing = rp == Phase::Staging || rp == Phase::Running;
        auto stopRace = [&] { std::lock_guard<std::mutex> l(mx); cmdRaceStop = true; raceShown = DragRace::View{}; };
        auto startRace = [&](bool rematch) {
            if (!raceable(specs[current])) { say("Pick a car or bike to race"); return; }
            const RaceMode& m = RACE_MODES[raceModeIdx];
            const bool climb = m.skill == 3;
            const bool again = rematch && rivalIdx >= 0 && rivalIdx != current;
            if (!again) rivalIdx = pickRival(specs, current, climb ? 1.06 - 0.015 * std::min(ladder, 8) : m.skill == 0 ? 1.05 : m.skill == 2 ? 0.98 : 1.0, pickRng);
            autoOn = false; latched = 0; raceScored = false; newBest = false;
            auto mine = raceCar(specs[current]), his = raceCar(specs[rivalIdx]);
            garage.rest(); const Habits knows = garage.get(specs[rivalIdx].name);
            std::lock_guard<std::mutex> l(mx);
            carIn = std::move(mine); rivalIn = std::move(his);
            cmdMetres = m.metres; cmdSkill = climb ? (ladder < 2 ? 0 : ladder < 5 ? 1 : 2) : m.skill; cmdSeed = pickRng.next(); cmdAgain = again; cmdHabits = knows; cmdRace = true; cmdRaceStop = false;
        };
        for (int k : con.poll()) {
            if (k >= 'A' && k <= 'Z') k += 32;
            if (k == 'q' || k == 3) g_quit = true;
            else if (k == 'w' || k == 's') { if (autoOn) { autoOn = false; say("Auto-drive off, you have the pedals"); } latched = 0; }
            else if (k >= '0' && k <= '9') { latched = k == '0' ? 0 : (k - '0') / 9.0; autoOn = false; }
            else if (k == ' ' && racing) { latched = 1; std::lock_guard<std::mutex> l(mx); cmdLaunch = true; }     // off the line, foot flat
            else if (k == ' ') { blip = 0.22; autoOn = false; }
            else if (k == KRight || k == 'n') want = (current + 1) % static_cast<int>(specs.size());
            else if (k == KPgDn || k == ']') { const int pg = (current / ENGINES_PER_PAGE + 1) % pageCount; want = pg * ENGINES_PER_PAGE; }
            else if (k == KPgUp || k == '[') { const int pg = (current / ENGINES_PER_PAGE + pageCount - 1) % pageCount; want = pg * ENGINES_PER_PAGE; }
            else if (k == KLeft || k == 'p')  want = (current + static_cast<int>(specs.size()) - 1) % static_cast<int>(specs.size());
            else if (k == 'x') { std::lock_guard<std::mutex> l(mx); cmdShift = 1; }
            else if (k == 'z') { std::lock_guard<std::mutex> l(mx); cmdShift = -1; }
            else if (k == 'e') { std::lock_guard<std::mutex> l(mx); cmdIgnition = true; }
            else if (k == 'a') { if (!racing) { autoOn = !autoOn; std::lock_guard<std::mutex> l(mx); cmdAuto = true; } }
            else if (k == 'f') { if (racing) { stopRace(); say("Race abandoned"); } else startRace(false); }
            else if (k == 'y') { if (rp == Phase::Done) startRace(true); }
            else if (k == 'm') {
                if (!racing) {
                    raceModeIdx = (raceModeIdx + 1) % RACE_MODE_COUNT; const RaceMode& m = RACE_MODES[raceModeIdx];
                    char mb[96]; std::snprintf(mb, sizeof mb, m.skill == 3 ? "Race mode: %s, step %d: every win brings a quicker rival" : "Race mode: %s", m.name, ladder + 1);
                    say(mb);
                }
            }
            else if (k == 27) { if (rp != Phase::Off) { stopRace(); if (racing) say("Race abandoned"); } }
            else if (k == 'u') { studio.place = (studio.place + 1) % 3; say(std::string("Surroundings: ") + placeName(studio.place)); }
            else if (k == 'g') { autoGear = !autoGear; say(autoGear ? "Automatic gearbox: just use the gas and brake" : "Manual gearbox: X shifts up, Z shifts down"); }
            else if (k == 't') { traction = !traction; say(traction ? "Traction control on" : "Traction control off: expect wheelspin"); }
            else if (k == 'k') {
                if (rp == Phase::Off) {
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
        if (want != current && !racing) {
            if (rp == Phase::Done) stopRace();
            current = want; latched = 0; peakG = 0;
            auto e = std::make_unique<Engine>(specs[current]); e->setCold(0); e->start();
            std::lock_guard<std::mutex> l(mx); incoming = std::move(e);
        }
        thrCmd = std::max({con.gasLevel(), latched, blip > 0 ? 0.85 : 0.0});
        brakeCmd = con.braking ? 0.85 : 0.0;
        clutchCmd = con.clutch ? 1.0 : 0.0;
        if (tooFast.exchange(false)) say("Too fast for that gear: it would over-rev the engine");

        Telemetry t; std::vector<float> rec; std::unique_ptr<Engine> dead, deadRival; bool isRec; DragRace::View rv; Habits after;
        { std::lock_guard<std::mutex> l(mx); t = shown; rv = raceShown; after = learned; if (cmdRace) rv.phase = Phase::Off; rec.swap(recorded); dead = std::move(outgoing); deadRival = std::move(rivalOut); isRec = recording; }
        dead.reset(); deadRival.reset();
        if (rv.phase == Phase::Done && !raceScored) {                       // keep score once per race
            raceScored = true; latched = 0; offBest = 0;
            garage.put(specs[rivalIdx].name, after); garage.practise(specs[rivalIdx], pickRng.next());
            if (rv.won) { ++streak; if (RACE_MODES[raceModeIdx].skill == 3) ++ladder; }
            else { streak = 0; if (RACE_MODES[raceModeIdx].skill == 3 && ladder > 0) --ladder; }
            if (rv.me.et() > 0) {
                double& best = bestET[{current, static_cast<int>(rv.metres)}];
                newBest = best > 0 && rv.me.et() < best; offBest = best > 0 && !newBest ? rv.me.et() - best : 0;
                if (best <= 0 || newBest) best = rv.me.et();
            }
        }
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
        std::snprintf(line, sizeof line, "  \x1b[38;5;245mgearbox\x1b[0m %s   \x1b[38;5;245mtraction\x1b[0m %s   \x1b[38;5;245mmic\x1b[0m %s   \x1b[38;5;245mvolume\x1b[0m %.0f%%   %s",
                      s.propeller ? "none" : (autoOn ? "auto-drive" : autoGear ? "automatic" : "manual"), traction ? "on" : "off", micName(studio.mic), studio.volume * 100, placeName(studio.place));
        put(line);
        std::string doing;
        if (t.launch) doing = "\x1b[1;38;5;214mlaunch control: let go of the brake\x1b[0m";
        else if (std::fabs(t.slip) > 0.3 && t.kmh > 1) doing = t.slip > 0 ? "\x1b[1;38;5;196mwheelspin\x1b[0m" : "\x1b[1;38;5;196mwheels locking\x1b[0m";
        else if (t.jake) doing = "\x1b[1;38;5;214mengine brake on\x1b[0m";
        else if (t.traction) doing = "\x1b[38;5;214mtraction control\x1b[0m";
        else if (t.clutchSlip) doing = "\x1b[38;5;245mclutch slipping\x1b[0m";
        std::snprintf(line, sizeof line, "  %s  %s  %s", t.running ? "\x1b[38;5;78mengine running\x1b[0m" : "\x1b[38;5;214mengine off (E to start)\x1b[0m",
                      isRec ? "\x1b[38;5;196m\u25CF recording\x1b[0m " : "", doing.c_str());
        if (rv.phase == Phase::Off) put(line);
        else for (const std::string& x : raceScreen(rv, RACE_MODES[raceModeIdx].name, specs[rivalIdx].name, streak, newBest, offBest, T)) put(x);
        if (rv.phase == Phase::Off) {
        put("");
        put("  \x1b[1mW\x1b[0m/\u2191 gas  \x1b[1mS\x1b[0m/\u2193 brake  \x1b[1mV\x1b[0m clutch  \x1b[1mSpace\x1b[0m blip  \x1b[1m0-9\x1b[0m hold throttle  \x1b[1mX\x1b[0m/\x1b[1mZ\x1b[0m gear up/down");
        put("  \x1b[1mG\x1b[0m auto gearbox  \x1b[1mT\x1b[0m traction  \x1b[1mE\x1b[0m ignition  \x1b[1mA\x1b[0m auto-drive  \x1b[1mF\x1b[0m race  \x1b[1mM\x1b[0m mode  \x1b[1mU\x1b[0m place");
        std::string keys = "  \x1b[1m\u2190 \u2192\x1b[0m engine  \x1b[1mK\x1b[0m cold start  \x1b[1mC\x1b[0m mic  \x1b[1mR\x1b[0m record  \x1b[1m+/-\x1b[0m volume  \x1b[1mQ\x1b[0m quit";
        if (pageCount > 1) {
            std::snprintf(line, sizeof line, "  \x1b[1m[ ]\x1b[0m page %d/%d", page + 1, pageCount);
            keys += line;
        }
        put(keys);
        }
        std::string warn = cpu > 0.9 ? "This computer cannot keep up; build with optimisation (-O2)" : "";
        if (warn.empty() && rv.phase != Phase::Off) {                        // the note line is his while you race
            const bool over = rv.phase == Phase::Done; const std::string busy = over ? garage.text() : "";
            warn = "\x1b[38;5;245mrival  " + Garage::knows(over ? garage.get(specs[rivalIdx].name) : after) + (busy.empty() ? "" : " \u00B7 " + busy);
        }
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

// Runs the race logic without sound: a clean win and a red light, with believable, ordered times.
static bool raceTest(const EngineSpec& s) {
    using Phase = DragRace::Phase;
    auto run = [&](double leaveAt, DragRace& r) {
        auto me = raceCar(s), him = raceCar(s); double a, b, c, d;
        r.start(402.336, 2, 11);
        for (double t = 0; t < 60 && r.v.phase != Phase::Done; t += 0.005) {
            me->setAutomatic(true); me->setThrottle(1); me->setBrake(0);
            if (r.v.lights >= 1 && r.v.clock >= leaveAt && r.held()) r.launch();
            r.tick(*me, *him, 0.005, false);
            for (int i = 0; i < 480; ++i) { me->step(a, b, c, d); him->step(a, b, c, d); }
        }
    };
    DragRace early, good; run(-0.2, early); run(0.12, good);
    const DragRace::Car& m = good.v.me;
    const bool ok = early.v.foul && !early.v.won && good.v.phase == Phase::Done && !good.v.foul && std::fabs(m.react - 0.12) < 0.02
                    && m.ft60 > 1.2 && m.ft60 < m.eighth && m.eighth < m.et() && m.et() > 6 && m.et() < 30 && good.v.rival.line > 0
                    && good.v.won == (m.line < good.v.rival.line);
    std::printf("%-4s %-22s race: 60 ft %.2f, 1/8 %.2f, 1/4 %.2f s @ %.0f km/h, red light %s\n", ok ? "ok" : "FAIL", s.name.c_str(), m.ft60, m.eighth, m.et(), m.trap, early.v.foul ? "called" : "missed");
    return ok;
}

// The rival must get quicker with practice, and still make mistakes when he knows the car.
static bool practiceTest(const EngineSpec& s) {
    Practice p; Habits h; p.start(h, s, 5); double first = 0;
    for (int run = 0; run < 12; ++run) {
        Engine car(s, false); car.setCold(0); car.warmStart(); car.userShift(+1);
        while (!p.step(car, 1)) {}
        if (!run) first = p.best.best;
    }
    RivalDriver d; d.known.runs = 9999; int reds = 0;
    for (uint32_t i = 1; i <= 2000; ++i) { d.meet(0.93, i * 7919); reds += d.react < 0; }
    const bool ok = p.best.runs == 12 && first > 6 && p.best.best < first - 0.01 && reds > 20 && reds < 200;
    std::printf("%-4s %-22s practice: %.3f to %.3f s in 12 runs, %d red lights in 2000\n", ok ? "ok" : "FAIL", s.name.c_str(), first, p.best.best, reds);
    return ok;
}

// Every tuned build must start, take a blip and settle back to idle, anti-lag or not.
static bool buildTest(const std::vector<EngineSpec>& specs) {
    int bad = 0; const auto builds = makeTunedEngines(specs);
    for (const EngineSpec& s : builds) {
        Engine e(s, false); e.setCold(0); e.warmStart(); double a, b, c, d;
        auto run = [&](double gas, double seconds) { e.setThrottle(gas); for (int i = 0; i < static_cast<int>(SR * seconds); ++i) e.step(a, b, c, d); };
        run(1, 0.6); run(0, 9);
        const Telemetry t = e.telemetry();
        if (!t.running || t.rpm > s.idle * 1.4 || t.rpm < s.idle * 0.6 || s.engineCode.empty() || s.gears < 1) { ++bad; std::printf("FAIL %-22s settles at %.0f rpm (idle %.0f)\n", s.name.c_str(), t.rpm, s.idle); }
    }
    if (!bad) std::printf("ok   %zu tuned builds start and settle to idle\n", builds.size());
    return !bad;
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
              "firing-order --race <n|name> <file.wav> [rival]    a quarter-mile race, both cars\n"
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
    if (cmd == "--race" && argc >= 4) {
        const int idx = findEngine(specs, argv[2]), other = argc > 4 ? findEngine(specs, argv[4]) : -1;
        if (idx < 0 || (argc > 4 && other < 0)) return 1;
        return renderRace(specs, idx, other, argv[3]) ? 0 : 1;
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
        for (const EngineSpec& s : specs) if (s.name == "Muscle V8" || s.name == "Hellcat HEMI SC" || s.name == "Superbike Four" || s.name == "Honda F20C") if (!raceTest(s)) rc = 1;
        for (const EngineSpec& s : specs) if (s.name == "Superbike Four" || s.name == "SR20DET Turbo") if (!practiceTest(s)) rc = 1;
        if (!buildTest(specs)) rc = 1;
        return rc;
    }
    if (cmd == "--version") { std::puts("firing-order 1.3.0"); return 0; }
    return usage(cmd == "--help" || cmd == "-h" ? 0 : 1);
}
