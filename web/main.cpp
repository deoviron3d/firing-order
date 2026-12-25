// =============================================================================
//  FIRING ORDER  -  WebAssembly host (see build-wasm.sh)
//  SPDX-License-Identifier: MIT
// =============================================================================
//
//  A tiny C ABI over engine-core.hpp so the same simulation that drives the
//  terminal program can render samples for any host. The caller owns the
//  audio device and calls fo_render() for each block.
//
//    int         fo_count()                  number of engines (92)
//    const char* fo_name(int i)              engine i's name (0-based)
//    float       fo_redline()                selected engine's redline
//    int         fo_gearbox()                0 manual, 1 auto, 2 DCT, 3 sequential (-1 propeller)
//    int         fo_gears()                  gear count of the selected engine
//    void        fo_select(int i)            load engine i and start it
//    void        fo_pedals(float g, b, c)    throttle / brake / clutch, 0..1
//    void        fo_shift(int dir)           gear up (+1) / down (-1)
//    void        fo_ignite()                 toggle the engine on/off
//    void        fo_set_auto(int on)         automatic gearbox
//    void        fo_set_traction(int on)     traction control
//    void        fo_set_crackle(int on)      exhaust pops/bangs on/off
//    void        fo_set_valve(int mode)      exhaust valve: 0 shut, 1 open, 2 automatic
//    int         fo_valve() / fo_valve_mode()  valve open now? / selected mode
//    void        fo_race_start(int ai)       rival car for a head-to-head race
//    void        fo_race_stop()              remove the rival
//    void        fo_ai_pedals(float,float,float)  rival throttle/brake/clutch
//    void        fo_ai_shift(int dir)        rival gear change
//    void        fo_race_gap(float m)        rival metres ahead (+ ahead)
//    void        fo_set_drag(float s)        your slipstream drag scale
//    void        fo_ai_set_drag(float s)     rival's drag scale
//    void        fo_beep(float hz, float s)  countdown beep; fo_thump(float) sub thump; fo_whoosh() pass whoosh
//    float       fo_ai_rpm() / fo_ai_kmh() / fo_ai_redline();  int fo_ai_gear()/fo_ai_gears()/fo_raceable(i)
//    void        fo_set_volume(float v)      master volume, 0..1.5
//    void        fo_render(float* out, int)  interleaved stereo float samples
//    float       fo_rpm() / fo_kmh()         dashboard readouts
//    int         fo_gear()                   0 = neutral, else the gear
//    float       fo_throttle() / fo_boost()  live load and boost (bar)
//    int         fo_blown() / fo_cylinders() / fo_diesel() / fo_kind() / fo_propeller()
//    float       fo_idle() / fo_crackle_tune()  engine characteristics
//    void        fo_set_mic(int)             0 outside, 1 engine bay, 2 cabin
//    int         fo_race_active()            rival present
//    void        fo_render_split(float*, float*, float*, int)  player stereo, rival mono, layers (intake/tick/blower)
//
//  Build (wasi-sdk clang++):
//    clang++ --target=wasm32-wasip1 -mexec-model=reactor -O2 -std=c++17
//        -Wl,--export=fo_count ... web/main.cpp -o web/firing-order-core.wasm
//  web/build-wasm.sh does exactly this. The same file also compiles natively
//  for testing the API in a native host.

#include "../engine-core.hpp"

#include <cmath>
#include <cstring>
#include <memory>
#include <algorithm>
#include <vector>

namespace {
const std::vector<EngineSpec>& specs() {
    static const std::vector<EngineSpec> s = makeEngines();
    return s;
}
std::unique_ptr<Engine> eng;
Studio studio, splitStudio;
float pedalGas = 0, pedalBrake = 0, pedalClutch = 0;
bool autoGear = true, tractionOn = true, crackleOn = true;
int valveMode = 1;
int selected = -1;

// ---- head-to-head race: a second engine for the rival, heard in the right ear ----
std::unique_ptr<Engine> aiEng;
Studio aiStudio;
float aiGas = 0, aiBrake = 0, aiClutch = 0, raceGap = 0;
std::vector<float> aiBuf, aiRingL, aiRingR, aiSplitRing;  // rival Doppler delay lines
std::vector<float> aiMono;
double aiWritePos = 0, aiReadPos = 0, aiRate = 1;
double splitWritePos = 0, splitReadPos = 0, splitRate = 1;
OnePole aiAirL, aiAirR, splitAir, whooshA, whooshB;
float beepT = 0, beepF = 0, beepPhase = 0, thumpEnv = 0, thumpPhase = 0, whooshT = 0;
Rng fxRng;
double clampLive(double v, double lo, double hi) { return v < lo ? lo : (v > hi ? hi : v); }

float clamp01(float v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

void setEngineControls() {
    eng->setThrottle(pedalGas); eng->setBrake(pedalBrake); eng->setClutch(pedalClutch);
    eng->setAutomatic(autoGear); eng->setTraction(tractionOn);
    eng->setCrackle(crackleOn); eng->setValveMode(valveMode);
}
void setRivalControls() {
    aiEng->setThrottle(aiGas); aiEng->setBrake(aiBrake); aiEng->setClutch(aiClutch);
    aiEng->setAutomatic(false); aiEng->setTraction(tractionOn);
    aiEng->setCrackle(crackleOn); aiEng->setValveMode(2);
}
void splitEffects(float* out, int frames) {
    const double dt = frames / 48000.0;
    if (beepT > 0) {
        beepT -= static_cast<float>(dt);
        const float env = static_cast<float>(clampLive(beepT * 6.0, 0, 1));
        for (int n = 0; n < frames; ++n) {
            beepPhase += 2 * PI * beepF / RATE;
            const float s = static_cast<float>(std::sin(beepPhase) * 0.10 * env);
            out[2 * n] += s; out[2 * n + 1] += s;
        }
    }
    if (thumpEnv > 0.001f) {
        thumpEnv *= static_cast<float>(std::exp(-dt * 8.0));
        for (int n = 0; n < frames; ++n) {
            thumpPhase += 2 * PI * 55.0 / RATE;
            const float s = static_cast<float>(std::sin(thumpPhase) * thumpEnv);
            out[2 * n] += s; out[2 * n + 1] += s;
        }
    }
    if (whooshT > 0) {
        whooshT -= static_cast<float>(dt);
        const double e = whooshT > 0 ? std::sin(PI * (0.5 - whooshT) / 0.5) * 0.16 : 0;
        if (e > 0) for (int n = 0; n < frames; ++n) {
            double w = whooshA.lp(fxRng.bi()); w -= whooshB.lp(w);
            out[2 * n] += static_cast<float>(w * e); out[2 * n + 1] += static_cast<float>(w * e);
        }
    }
}
}  // namespace

extern "C" {

int fo_count() { return static_cast<int>(specs().size()); }

const char* fo_name(int i) {
    return (i >= 0 && i < static_cast<int>(specs().size())) ? specs()[i].name.c_str() : "";
}

float fo_redline() { return selected >= 0 ? static_cast<float>(specs()[selected].redline) : 0; }

int fo_gearbox() {
    if (selected < 0 || specs()[selected].propeller) return -1;
    return static_cast<int>(specs()[selected].gearbox);
}

int fo_gears() { return selected >= 0 ? specs()[selected].gears : 0; }

void fo_select(int i) {
    if (i < 0 || i >= static_cast<int>(specs().size())) return;
    selected = i;
    eng = std::make_unique<Engine>(specs()[i]);
    eng->start(); eng->setValveMode(valveMode);
    studio.mic = 0;                 // outside microphone, like the terminal default
    studio.volume = 0.85;
    splitStudio.resetWeb(); splitStudio.mic = 0; splitStudio.volume = 0.85; splitStudio.separateLayers = true;
    pedalGas = pedalBrake = pedalClutch = 0;
}

void fo_pedals(float gas, float brake, float clutch) {
    pedalGas = clamp01(gas); pedalBrake = clamp01(brake); pedalClutch = clamp01(clutch);
}

void fo_shift(int dir) { if (eng) eng->userShift(dir); }

void fo_ignite() { if (eng) eng->toggleIgnition(); }

void fo_set_auto(int on) { autoGear = on != 0; }

void fo_set_traction(int on) { tractionOn = on != 0; }

void fo_set_crackle(int on) { crackleOn = on != 0; }

void fo_set_valve(int mode) { valveMode = (mode < 0 || mode > 2) ? 1 : mode; if (eng) eng->setValveMode(valveMode); }
int fo_valve() { return (eng && !eng->valveOpenNow()) ? 0 : 1; }
int fo_valve_mode() { return valveMode; }

void fo_set_volume(float v) { const float x = v < 0 ? 0 : (v > 1.5f ? 1.5 : v); studio.volume = x; splitStudio.volume = x; }
void fo_set_mic(int m) { const int x = m < 0 || m > 2 ? 0 : m; studio.mic = x; splitStudio.mic = x; }

float fo_throttle() { return eng ? static_cast<float>(eng->telemetry().throttle) : 0; }
float fo_pedal() { return eng ? static_cast<float>(eng->telemetry().pedal) : 0; }
float fo_boost() { return eng ? static_cast<float>(eng->telemetry().boost) : 0; }
float fo_boost_max() { return selected >= 0 ? static_cast<float>(specs()[selected].boostBar) : 0; }
int fo_bov() { return selected >= 0 ? static_cast<int>(specs()[selected].bov) : 0; }
float fo_idle() { return selected >= 0 ? static_cast<float>(specs()[selected].idle) : 0; }
float fo_crackle_tune() { return selected >= 0 ? static_cast<float>(specs()[selected].crackle) : 0; }
int fo_blown() { return selected >= 0 ? static_cast<int>(specs()[selected].blown) : 0; }
int fo_cylinders() { return selected >= 0 ? static_cast<int>(specs()[selected].cyl.size()) : 0; }
int fo_diesel() { return selected >= 0 && specs()[selected].diesel ? 1 : 0; }
int fo_kind() { return selected >= 0 ? static_cast<int>(specs()[selected].kind) : 0; }
int fo_propeller() { return selected >= 0 && specs()[selected].propeller ? 1 : 0; }
int fo_flap() { return selected >= 0 && specs()[selected].flap ? 1 : 0; }
int fo_running() { return eng && eng->telemetry().running ? 1 : 0; }
int fo_race_active() { return aiEng ? 1 : 0; }

void fo_render(float* out, int frames) {
    if (!eng) { std::memset(out, 0, sizeof(float) * 2 * frames); return; }
    eng->setThrottle(pedalGas);
    eng->setBrake(pedalBrake);
    eng->setClutch(pedalClutch);
    eng->setAutomatic(autoGear);
    eng->setTraction(tractionOn);
    eng->setCrackle(crackleOn); eng->setValveMode(valveMode);
    studio.render(*eng, out, frames);
    const double dtF = frames / 48000.0;
    auto clamp1 = [](double v) { return v > 1 ? 1.0 : (v < -1 ? -1.0 : v); };
    if (aiEng) {
        aiEng->setThrottle(aiGas);
        aiEng->setBrake(aiBrake);
        aiEng->setClutch(aiClutch);
        aiEng->setAutomatic(false);
        aiEng->setTraction(tractionOn);
        aiEng->setCrackle(crackleOn); aiEng->setValveMode(2);   // the rival's valve works for a living
        for (int n = 0; n < frames; ++n) out[2 * n + 1] *= 0.42f;   // your car belts out of the left ear
        if (static_cast<int>(aiBuf.size()) < frames * 2) aiBuf.resize(frames * 2);
        // The rival rendered raw, not through a microphone chain: clean and present, while the
        // distance law below still places him. No double low-pass, no AGC pumping.
        for (int n = 0; n < frames; ++n) {
            double msum = 0;
            for (int k = 0; k < 2; ++k) {
                double a, b, c, d; aiEng->step(a, b, c, d);
                msum += 0.5 * (a + b) + 0.5 * c + 0.6 * d + 0.25 * aiEng->road;
            }
            aiBuf[2 * n] = aiBuf[2 * n + 1] = static_cast<float>(msum * 0.11);   // raw channels run hot vs the mic chain; scale to sit beside the player's level
        }
        const double gap = raceGap, dist = std::sqrt(gap * gap + 16.0);
        double g = std::min(1.0, 14.0 / dist);
        if (dist > 400) g *= clampLive((600.0 - dist) / 200.0, 0, 1);
        const double fc = clampLive(14000.0 * std::pow(6.0 / dist, 0.45), 1200, 12000) * (gap < 0 ? 0.85 : 1.0);   // behind you: exhaust points away, a touch duller
        aiAirL.set(fc); aiAirR.set(fc);
        const double gl = g * (gap >= 0 ? 0.45 : 0.18), gr = g * (gap >= 0 ? 0.95 : 1.0);   // the rival lives in the right ear
        const double relV = (aiEng->telemetry().kmh - eng->telemetry().kmh) / 3.6 * (gap / dist);
        aiRate += (clampLive(1.0 - relV / 343.0, 0.8, 1.3) - aiRate) * 0.1;
        for (int n = 0; n < frames; ++n) {
            aiRingL[static_cast<size_t>(aiWritePos) & 65535] = aiBuf[2 * n];
            aiRingR[static_cast<size_t>(aiWritePos) & 65535] = aiBuf[2 * n + 1];
            ++aiWritePos;
            if (aiWritePos - aiReadPos < 64) aiReadPos = aiWritePos - 64;
            const long long i0 = static_cast<long long>(std::floor(aiReadPos));
            const double fr = aiReadPos - i0;
            const double sL = aiRingL[i0 & 65535] * (1 - fr) + aiRingL[(i0 + 1) & 65535] * fr;
            const double sR = aiRingR[i0 & 65535] * (1 - fr) + aiRingR[(i0 + 1) & 65535] * fr;
            aiReadPos += aiRate;
            out[2 * n]     = static_cast<float>(clamp1(out[2 * n] + aiAirL.lp(sL) * gl));
            out[2 * n + 1] = static_cast<float>(clamp1(out[2 * n + 1] + aiAirR.lp(sR) * gr));
        }
    }
    if (beepT > 0) {
        beepT -= static_cast<float>(dtF);
        const float env = static_cast<float>(clampLive(beepT * 6.0, 0, 1));
        for (int n = 0; n < frames; ++n) {
            beepPhase += 2 * PI * beepF / RATE;
            const float s = static_cast<float>(std::sin(beepPhase) * 0.10 * env);
            out[2 * n] = static_cast<float>(clamp1(out[2 * n] + s)); out[2 * n + 1] = static_cast<float>(clamp1(out[2 * n + 1] + s));
        }
    }
    if (thumpEnv > 0.001f) {
        thumpEnv *= static_cast<float>(std::exp(-dtF * 8.0));
        for (int n = 0; n < frames; ++n) {
            thumpPhase += 2 * PI * 55.0 / RATE;
            const float s = static_cast<float>(std::sin(thumpPhase) * thumpEnv);
            out[2 * n] = static_cast<float>(clamp1(out[2 * n] + s)); out[2 * n + 1] = static_cast<float>(clamp1(out[2 * n + 1] + s));
        }
    }
    if (whooshT > 0) {
        whooshT -= static_cast<float>(dtF);
        const double e = whooshT > 0 ? std::sin(PI * (0.5 - whooshT) / 0.5) * 0.16 : 0;
        if (e > 0) for (int n = 0; n < frames; ++n) {
            double w = whooshA.lp(fxRng.bi()); w -= whooshB.lp(w);
            out[2 * n] = static_cast<float>(clamp1(out[2 * n] + w * e)); out[2 * n + 1] = static_cast<float>(clamp1(out[2 * n + 1] + w * e));
        }
    }
}

void fo_render_split(float* player, float* rival, float* layers, int frames) {
    if (!eng) {
        std::memset(player, 0, sizeof(float) * 2 * frames);
        std::memset(rival, 0, sizeof(float) * frames);
        std::memset(layers, 0, sizeof(float) * 3 * frames);
        return;
    }
    setEngineControls();
    splitStudio.separateLayers = true;
    splitStudio.render(*eng, player, frames, 1, 1, layers);
    if (aiEng) {
        setRivalControls();
        if (static_cast<int>(aiMono.size()) < frames) aiMono.resize(frames);
        for (int n = 0; n < frames; ++n) {
            double sum = 0;
            for (int k = 0; k < 2; ++k) {
                double a, b, c, d; aiEng->step(a, b, c, d);
                sum += 0.5 * (a + b) + 0.5 * c + 0.6 * d + 0.25 * aiEng->road;
            }
            aiMono[n] = static_cast<float>(sum * 0.11);
        }
        const double gap = raceGap, dist = std::sqrt(gap * gap + 16.0);
        double g = dist > 400 ? clampLive((600.0 - dist) / 200.0, 0, 1) : 1.0;
        const double fc = clampLive(14000.0 * std::pow(6.0 / dist, 0.45), 1200, 12000) * (gap < 0 ? 0.85 : 1.0);
        splitAir.set(fc);
        const double relV = (aiEng->telemetry().kmh - eng->telemetry().kmh) / 3.6 * (gap / dist);
        splitRate += (clampLive(1.0 - relV / 343.0, 0.8, 1.3) - splitRate) * 0.1;
        for (int n = 0; n < frames; ++n) {
            aiSplitRing[static_cast<size_t>(splitWritePos) & 65535] = aiMono[n];
            ++splitWritePos;
            if (splitWritePos - splitReadPos < 64) splitReadPos = splitWritePos - 64;
            const long long i0 = static_cast<long long>(std::floor(splitReadPos));
            const double fr = splitReadPos - i0;
            const double s = aiSplitRing[i0 & 65535] * (1 - fr) + aiSplitRing[(i0 + 1) & 65535] * fr;
            splitReadPos += splitRate;
            rival[n] = static_cast<float>(splitAir.lp(s) * g);
        }
    } else std::memset(rival, 0, sizeof(float) * frames);
    splitEffects(player, frames);
}

float fo_rpm() { return eng ? static_cast<float>(eng->telemetry().rpm) : 0; }
float fo_kmh() { return eng ? static_cast<float>(eng->telemetry().kmh) : 0; }
int fo_gear() { return eng ? eng->telemetry().gear : 0; }

void fo_race_start(int aiIdx) {
    if (aiIdx < 0 || aiIdx >= static_cast<int>(specs().size())) return;
    aiEng = std::make_unique<Engine>(specs()[aiIdx]);
    aiEng->start();
    if (specs()[aiIdx].gears > 1 && aiEng->telemetry().gear == 0) aiEng->userShift(+1);
    aiEng->setAutomatic(false);
    aiEng->setTraction(tractionOn);
    aiEng->setCrackle(crackleOn); aiEng->setValveMode(2);   // the rival's valve works for a living
    aiStudio.mic = 0; aiStudio.volume = 0.85;
    aiGas = aiBrake = aiClutch = 0; raceGap = 0;
    aiRingL.assign(65536, 0.0f); aiRingR.assign(65536, 0.0f); aiSplitRing.assign(65536, 0.0f);
    aiWritePos = 40000; aiReadPos = 40000 - 560; aiRate = 1;
    splitWritePos = 40000; splitReadPos = 40000 - 560; splitRate = 1;
    whooshA.set(2400); whooshB.set(300);
}

void fo_race_stop() { aiEng.reset(); }

void fo_ai_pedals(float g, float b, float c) { aiGas = clamp01(g); aiBrake = clamp01(b); aiClutch = clamp01(c); }

void fo_ai_shift(int dir) { if (aiEng) aiEng->userShift(dir); }

void fo_race_gap(float m) { raceGap = m; }

void fo_set_drag(float s) { if (eng) eng->setDragScale(s); }

void fo_ai_set_drag(float s) { if (aiEng) aiEng->setDragScale(s); }

void fo_beep(float freq, float dur) { beepF = freq; beepT = dur; }

void fo_thump(float amp) { thumpEnv = amp; }

void fo_whoosh() { whooshT = 0.5f; }

float fo_ai_rpm() { return aiEng ? static_cast<float>(aiEng->telemetry().rpm) : 0; }
float fo_ai_kmh() { return aiEng ? static_cast<float>(aiEng->telemetry().kmh) : 0; }
float fo_ai_redline() { return aiEng ? static_cast<float>(aiEng->spec.redline) : 0; }
int fo_ai_gear() { return aiEng ? aiEng->telemetry().gear : 0; }
int fo_ai_gears() { return aiEng ? aiEng->spec.gears : 0; }

int fo_raceable(int i) {
    if (i < 0 || i >= static_cast<int>(specs().size())) return 0;
    const EngineSpec& s = specs()[i];
    return (!s.propeller && !s.flap && s.gears > 1) ? 1 : 0;
}

}  // extern "C"
