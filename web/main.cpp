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
//    void        fo_set_volume(float v)      master volume, 0..1.5
//    void        fo_render(float* out, int)  interleaved stereo float samples
//    float       fo_rpm() / fo_kmh()         dashboard readouts
//    int         fo_gear()                   0 = neutral, else the gear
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
}

float fo_rpm() { return eng ? static_cast<float>(eng->telemetry().rpm) : 0; }
float fo_kmh() { return eng ? static_cast<float>(eng->telemetry().kmh) : 0; }
int fo_gear() { return eng ? eng->telemetry().gear : 0; }

}  // extern "C"
