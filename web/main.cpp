// =============================================================================
//  FIRING ORDER  -  browser host (compiled to WebAssembly, see build-wasm.sh)
//  SPDX-License-Identifier: MIT
// =============================================================================
//
//  A tiny C ABI over engine-core.hpp so the same simulation that drives the
//  terminal program can render samples for a web page. The JavaScript host
//  (app.js) owns the audio device and calls fo_render() for each block.
//
//    int         fo_count()                  number of engines (72)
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
//    void        fo_traffic_on(int on, unsigned seed)  traffic around you on/off (new road each time)
//    int         fo_traffic_step(float dt)   move the cars on dt seconds at your speed; 1 on the frame you hit one
//    int         fo_traffic_count()          cars on the road now
//    void        fo_traffic_car(int i, float* out)   9 floats: lane, lat, metres from you, km/h, accel, cylinders, braking, kind, flags (1 racing you, 2 police lights)
//    void        fo_traffic_stats(float* out)        4 floats: crashes, metres driven, your km/h, seconds left on CRASH
//    void        fo_traffic_status(float* out)       8 floats: race (0 none, 1 staging, 2 racing, 3 result), race result (1 won, 2 lost, 3 off), metres you and rival, seconds to GO, police (0 none, 1 chasing, 2 pulled over, 3 leaving), seconds stopped, fines
//
//  Build (wasi-sdk clang++):
//    clang++ --target=wasm32-wasip1 -mexec-model=reactor -O2 -std=c++17
//        -Wl,--export=fo_count ... web/main.cpp -o web/firing-order-core.wasm
//  web/build-wasm.sh does exactly this. The same file also compiles natively
//  (g++ web/main.cpp) for testing the API without a browser.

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
Studio studio;
float pedalGas = 0, pedalBrake = 0, pedalClutch = 0;
bool autoGear = true, tractionOn = true, crackleOn = true;
int selected = -1;

// ---- traffic: the cars around you (engine-core.hpp section 8) ----
Traffic traffic;
TrafficSound trafficSound;
std::vector<TrafficVoice> trafficVoices;
bool trafficOn = false;

// ---- head-to-head race: a second engine for the rival, heard in the right ear ----
std::unique_ptr<Engine> aiEng;
Studio aiStudio;
float aiGas = 0, aiBrake = 0, aiClutch = 0, raceGap = 0;
std::vector<float> aiBuf, aiRingL, aiRingR;              // rival Doppler delay line
double aiWritePos = 0, aiReadPos = 0, aiRate = 1;
OnePole aiAirL, aiAirR, whooshA, whooshB;
float beepT = 0, beepF = 0, beepPhase = 0, thumpEnv = 0, thumpPhase = 0, whooshT = 0;
Rng fxRng;
double clampLive(double v, double lo, double hi) { return v < lo ? lo : (v > hi ? hi : v); }

float clamp01(float v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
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
    eng->start();
    studio.mic = 0;                 // outside microphone, like the terminal default
    studio.volume = 0.85;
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

void fo_set_volume(float v) { studio.volume = v < 0 ? 0 : (v > 1.5f ? 1.5 : v); }

void fo_render(float* out, int frames) {
    if (!eng) { std::memset(out, 0, sizeof(float) * 2 * frames); return; }
    eng->setThrottle(pedalGas);
    eng->setBrake(pedalBrake);
    eng->setClutch(pedalClutch);
    eng->setAutomatic(autoGear);
    eng->setTraction(tractionOn);
    eng->setCrackle(crackleOn);
    studio.render(*eng, out, frames);
    const double dtF = frames / 48000.0;
    auto clamp1 = [](double v) { return v > 1 ? 1.0 : (v < -1 ? -1.0 : v); };
    if (aiEng) {
        aiEng->setThrottle(aiGas);
        aiEng->setBrake(aiBrake);
        aiEng->setClutch(aiClutch);
        aiEng->setAutomatic(false);
        aiEng->setTraction(tractionOn);
        aiEng->setCrackle(crackleOn);
        for (int n = 0; n < frames; ++n) out[2 * n + 1] *= 0.42f;   // your car belts out of the left ear
        if (static_cast<int>(aiBuf.size()) < frames * 2) aiBuf.resize(frames * 2);
        aiStudio.render(*aiEng, aiBuf.data(), frames);
        const double gap = raceGap, dist = std::sqrt(gap * gap + 16.0);
        double g = std::min(1.0, 7.0 / dist);
        if (dist > 200) g *= clampLive((260.0 - dist) / 60.0, 0, 1);
        const double fc = clampLive(9000.0 * std::pow(6.0 / dist, 0.7), 300, 9000) * (gap < 0 ? 0.7 : 1.0);   // behind you: exhaust points away, duller
        aiAirL.set(fc); aiAirR.set(fc);
        const double gl = g * (gap >= 0 ? 0.38 : 0.14), gr = g * (gap >= 0 ? 0.92 : 1.0);   // the rival lives in the right ear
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
    if (trafficOn) trafficSound.render(trafficVoices, out, frames);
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

float fo_rpm() { return eng ? static_cast<float>(eng->telemetry().rpm) : 0; }
float fo_kmh() { return eng ? static_cast<float>(eng->telemetry().kmh) : 0; }
int fo_gear() { return eng ? eng->telemetry().gear : 0; }

void fo_traffic_on(int on, unsigned seed) {
    trafficOn = on != 0;
    if (trafficOn) traffic.reset(seed);
    else trafficVoices.clear();
}

int fo_traffic_step(float dt) {
    if (!trafficOn) return 0;
    const double kmh = eng ? eng->telemetry().kmh : 0.0;
    const bool crashed = traffic.step(dt, kmh);
    if (crashed) trafficSound.crash();
    traffic.voices(trafficVoices);
    return crashed ? 1 : 0;
}

int fo_traffic_count() { return static_cast<int>(traffic.cars.size()); }

void fo_traffic_car(int i, float* out) {
    if (i < 0 || i >= static_cast<int>(traffic.cars.size())) { std::memset(out, 0, sizeof(float) * 9); return; }
    const TrafficCar& c = traffic.cars[i];
    out[0] = static_cast<float>(c.lane);
    out[1] = static_cast<float>(c.lat);
    out[2] = static_cast<float>(c.x - traffic.meX);
    out[3] = static_cast<float>(c.v * 3.6);
    out[4] = static_cast<float>(c.acc);
    out[5] = static_cast<float>(c.cyl);
    out[6] = c.braking() ? 1.0f : 0.0f;
    out[7] = static_cast<float>(c.kind);
    out[8] = (c.racer ? 1.0f : 0.0f) + (c.lights ? 2.0f : 0.0f);
}

void fo_traffic_status(float* out) {
    const TrafficStatus& s = traffic.st;
    out[0] = static_cast<float>(s.race);
    out[1] = static_cast<float>(s.raceWon);
    out[2] = static_cast<float>(s.raceMe);
    out[3] = static_cast<float>(s.raceThem);
    out[4] = static_cast<float>(s.raceGo);
    out[5] = static_cast<float>(s.police);
    out[6] = static_cast<float>(s.stopped);
    out[7] = static_cast<float>(s.fines);
}

void fo_traffic_stats(float* out) {
    out[0] = static_cast<float>(traffic.crashes);
    out[1] = static_cast<float>(traffic.trip);
    out[2] = static_cast<float>(traffic.meV * 3.6);
    out[3] = static_cast<float>(traffic.flash);
}

void fo_race_start(int aiIdx) {
    if (aiIdx < 0 || aiIdx >= static_cast<int>(specs().size())) return;
    aiEng = std::make_unique<Engine>(specs()[aiIdx]);
    aiEng->start();
    if (specs()[aiIdx].gears > 1 && aiEng->telemetry().gear == 0) aiEng->userShift(+1);
    aiEng->setAutomatic(false);
    aiEng->setTraction(tractionOn);
    aiEng->setCrackle(crackleOn);
    aiStudio.mic = 0; aiStudio.volume = 0.85;
    aiGas = aiBrake = aiClutch = 0; raceGap = 0;
    aiRingL.assign(65536, 0.0f); aiRingR.assign(65536, 0.0f);
    aiWritePos = 40000; aiReadPos = 40000 - 560; aiRate = 1;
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
