// =============================================================================
//  FIRING ORDER  -  WebAssembly host (see build-wasm.sh)
//  SPDX-License-Identifier: MIT
// =============================================================================
//
//  A tiny C ABI over engine-core.hpp so the same simulation that drives the
//  terminal program can render samples for any host. The caller owns the
//  audio device and calls fo_render() for each block.
//
//    int         fo_count()                  number of engines (245)
//    const char* fo_name(int i)              engine i's name (0-based)
//    float       fo_redline()                selected engine's redline
//    int         fo_gearbox()                0 manual, 1 auto, 2 DCT, 3 sequential (-1 propeller)
//    int         fo_gears()                  gear count of the selected engine
//    float       fo_spec_info(int k)         0 physical; 1 bore, 2 stroke; 3/4 stock hp/rpm; 5/6 stock Nm/rpm;
//                                            7 final, 8 tire m, 9 transfer; 10/11/12 limiter rpm/Hz/duty;
//                                            13 launch, 14 stall; 15/16/17 shift up/down/cooldown; 18/19 rattle/drone;
//                                            20 gears, 21 gearbox, 22 modern, 23 litres, 24 compression, 25 idle, 26 redline;
//                                            27 torque scale, 28/29 scaled hp/Nm, 30 transfer already in final;
//                                            40 exhaust mean diameter m
//    const char* fo_spec_text(int k)         0 code, 1 firing, 2 induction, 3 exhaust, 4 gearbox, 5 blurb, 6 name
//    float       fo_ratio(int g) / fo_final_ratio(int g)  1-based gear ratio / effective final (split by gear)
//    int         fo_curve_count(); float fo_curve(int i, int field)  field 0 RPM, 1 stock Nm, 2 scaled Nm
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
//    void        fo_traffic_on(int on, unsigned seed)  traffic around you on/off (new road each time)
//    int         fo_traffic_step(float dt)   move the cars on dt seconds at your speed; 1 on the frame you hit one
//    int         fo_traffic_count()          cars on the road now
//    void        fo_traffic_car(int i, float* out)   9 floats: lane, lat, metres from you, km/h, accel, cylinders, braking, kind, flags (1 racing you, 2 police lights, 4/8 signalling left/right, 16 horn)
//    void        fo_traffic_stats(float* out)        4 floats: crashes, metres driven, your km/h, seconds left on CRASH
//    void        fo_traffic_steer(int dir)     your lane change: -1 left, +1 right
//    void        fo_traffic_audio(float* out, int frames)  the traffic sound alone, stereo
//    void        fo_traffic_score(float* out)  4 floats: score, combo, near misses, your drawn lane
//    void        fo_traffic_status(float* out)       8 floats: race (0 none, 1 staging, 2 racing, 3 result), race result (1 won, 2 lost, 3 off), metres you and rival, seconds to GO, police (0 none, 1 chasing, 2 pulled over, 3 leaving), seconds stopped, fines
//    float       fo_throttle() / fo_boost()  live load and boost (bar)
//    int         fo_blown() / fo_cylinders() / fo_diesel() / fo_kind() / fo_propeller()
//    float       fo_idle() / fo_crackle_tune()  engine characteristics
//    void        fo_set_mic(int)             0 outside, 1 engine bay, 2 cabin
//    int         fo_race_active()            rival present
//    float       fo_ai_get(int)              rival sample telemetry (0 throttle, 1 pedal, 2 idle, 3 blown, 4 cylinders, 5 kind, 6 diesel, 7 running, 8 starter, 9 limiter, 10 target, 11 cut count, 12 cut rate, 13 shifting, 14 cut, 15 valve, 16 boost, 17 boost max, 18 BOV, 19 crackle, 20 propeller, 21 flap, 22 shift progress)
//    void        fo_render_split(float*, float*, float*, int)  player stereo, rival mono, layers (intake/tick/blower)
//    void        fo_layer_budget(int)         0..3; web-only optional valve ticks
//    float       fo_firing_phase() / fo_cycle(); int fo_firing_events()  crank phase and combustion events
//    int         fo_cylinder_info(float*, int)  firing degrees, header length and bank, three floats per cylinder
//
//  Build (wasi-sdk clang++):
//    clang++ --target=wasm32-wasip1 -mexec-model=reactor -O2 -std=c++17
//        -Wl,--export=fo_count ... web/main.cpp -o web/firing-order-core.wasm
//  web/build-wasm.sh does exactly this. The same file also compiles natively
//  for testing the API in a native host.

#include "../engine-core.hpp"
#include "street-builds.hpp"
#if defined(__wasm_simd128__)
#include <wasm_simd128.h>
#endif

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
int selected = -1, selectedBuild = -1, layerBudget = 3;
std::array<float, 23> streetControls{};
double clampLive(double v, double lo, double hi);

void buildTransmission(EngineSpec& s, int i) {
    auto set = [&](std::initializer_list<double> ratios, double final, double tire, Gearbox type, const char* code) {
        s.ratios = ratios; s.finalRatios.clear(); s.finalDrive = final; s.tire = tire; s.transfer = 1; s.transferIncluded = false; s.gearbox = type; s.converter = type == Gearbox::Auto; s.gearboxCode = code; s.gears = static_cast<int>(s.ratios.size());
    };
    switch (i) {
        case 0: set({3.827, 2.360, 1.685, 1.312, 1.000, 0.793}, 3.266, 2.08, Gearbox::Manual, "V160 6MT"); break;
        case 1: case 38: set({3.214, 1.925, 1.302, 1.000, 0.752}, 4.111, 2.04, Gearbox::Manual, "FS5R30A 5MT"); break;
        case 2: set({3.827, 2.360, 1.685, 1.312, 1.000, 0.793}, 3.545, 2.04, Gearbox::Manual, "Getrag 6MT"); break;
        case 3: case 4: set({4.056, 2.301, 1.595, 1.248, 1.001, 0.796}, 3.700, 2.09, Gearbox::DCT, "GR6 6DCT"); s.transfer = 1.260; s.transferIncluded = true; break;
        case 5: set({3.266, 2.130, 1.517, 1.147, 0.921, 0.738}, 4.389, 1.94, Gearbox::Manual, "K-swap 6MT"); break;
        case 6: case 7: set({3.483, 2.015, 1.391, 1.000, 0.719}, 4.100, 2.02, Gearbox::Manual, "FD 5MT"); break;
        case 8: set({2.928, 1.950, 1.407, 1.031, 0.720}, 4.529, 2.02, Gearbox::Manual, "W5M51 5MT"); break;
        case 9: set({2.785, 1.950, 1.444, 1.096, 0.761}, 4.529, 2.02, Gearbox::Manual, "W5M51 5MT"); break;
        case 10: set({3.636, 2.375, 1.761, 1.346, 0.971, 0.756}, 3.900, 2.04, Gearbox::Manual, "TY856 6MT"); break;
        case 11: set({2.660, 1.780, 1.300, 1.000, 0.740, 0.500}, 3.730, 2.08, Gearbox::Manual, "T56 swap 6MT"); break;
        case 12: case 13: set({4.71, 3.14, 2.10, 1.67, 1.29, 1.00, 0.84, 0.67}, 2.62, 2.10, Gearbox::Auto, "8HP90 8AT"); s.converterStall = 2400; break;
        case 14: set({4.71, 3.14, 2.10, 1.67, 1.29, 1.00, 0.84, 0.67}, 3.09, 2.28, Gearbox::Auto, "8HP95 8AT"); s.converterStall = 2400; break;
        case 15: set({2.97, 2.07, 1.43, 1.00, 0.84, 0.56}, 3.42, 2.10, Gearbox::Manual, "M12 6MT"); break;
        case 16: set({4.56, 2.97, 2.08, 1.69, 1.27, 1.00, 0.85, 0.65}, 2.41, 2.10, Gearbox::Auto, "8L90 8AT"); s.converterStall = 2400; break;
        case 17: set({4.70, 2.99, 2.15, 1.80, 1.52, 1.28, 1.00, 0.85, 0.69, 0.64}, 2.85, 2.14, Gearbox::Auto, "10L90 10AT"); s.converterStall = 2400; break;
        case 18: set({4.806, 2.593, 1.701, 1.277, 1.000, 0.844, 0.671}, 3.462, 2.08, Gearbox::DCT, "M-DKG 7DCT"); break;
        case 19: set({5.000, 3.200, 2.143, 1.720, 1.313, 1.000, 0.823, 0.640}, 3.154, 2.10, Gearbox::Auto, "ZF 8HP 8AT"); s.converterStall = 2300; break;
        case 20: case 62: set({3.563, 2.526, 1.679, 1.022, 0.788, 0.761, 0.635}, 4.059, 2.04, Gearbox::DCT, "DQ500 7DCT"); s.finalRatios = {4.059, 3.450, 3.450, 4.059, 4.059, 3.450, 3.450}; break;
        case 21: set({3.500, 1.889, 1.231, 0.967, 0.806, 0.684}, 4.111, 2.02, Gearbox::Manual, "01E 6MT"); break;
        case 22: set({3.266, 2.130, 1.517, 1.147, 0.921, 0.738}, 4.389, 1.94, Gearbox::Manual, "X2M5 6MT"); break;
        case 23: set({3.266, 2.130, 1.517, 1.212, 0.972, 0.780}, 4.764, 1.95, Gearbox::Manual, "Y2M3 6MT"); break;
        case 24: set({3.133, 2.045, 1.481, 1.161, 0.943, 0.763}, 4.100, 1.99, Gearbox::Manual, "S2000 6MT"); s.transfer = 1.208; break;
        case 25: set({3.321, 1.902, 1.308, 1.000, 0.759}, 4.083, 2.02, Gearbox::Manual, "FS5W71C swap 5MT"); break;
        case 26: set({3.827, 2.360, 1.685, 1.312, 1.000, 0.793}, 3.266, 2.02, Gearbox::Manual, "V160 swap 6MT"); break;
        case 27: set({3.214, 1.925, 1.302, 1.000, 0.752}, 3.692, 2.00, Gearbox::Manual, "RS5R30A 5MT"); break;
        case 28: set({3.083, 1.684, 1.115, 0.833, 0.666}, 4.929, 1.99, Gearbox::Manual, "W5M33 AWD 5MT"); s.transfer = 1.090; s.transferIncluded = true; break;
        case 29: set({3.13, 2.59, 1.96, 1.24, 0.98, 0.98, 0.84}, 4.89, 2.17, Gearbox::DCT, "LDF 7DCT"); s.finalRatios = {4.89, 3.94, 3.94, 4.89, 4.89, 3.94, 3.94}; s.transfer = 1.06; s.transferIncluded = true; break;
        case 30: set({3.133, 2.588, 1.880, 1.140, 0.898, 0.884, 0.653}, 4.458, 2.10, Gearbox::DCT, "DL800 7DCT"); s.finalRatios = {4.458, 3.588, 3.588, 4.458, 4.458, 3.588, 3.588}; break;
        case 31: set({2.45, 1.45, 1.00, 0.69}, 3.73, 2.38, Gearbox::Auto, "47RE 4AT"); s.converterStall = 1900; break;
        case 32: set({3.094, 1.809, 1.406, 1.000, 0.711, 0.614}, 3.73, 2.40, Gearbox::Auto, "Allison 1000 6AT"); s.converterStall = 1700; break;
        case 33: set({3.933, 2.478, 1.700, 1.250, 0.975, 0.770}, 3.285, 2.00, Gearbox::Manual, "TL 6MT"); break;
        case 34: set({3.933, 2.478, 1.700, 1.250, 0.976, 0.771}, 3.550, 2.04, Gearbox::Manual, "Accord V6 6MT"); break;
        case 35: set({3.626, 2.200, 1.541, 1.213, 1.000, 0.767}, 3.692, 1.98, Gearbox::Manual, "S15 6MT"); break;
        case 36: set({3.321, 1.902, 1.308, 1.000, 0.759}, 4.083, 1.96, Gearbox::Manual, "FS5W71C 5MT"); break;
        case 37: set({3.214, 1.925, 1.302, 1.000, 0.752}, 4.111, 2.02, Gearbox::Manual, "FS5R30A 5MT"); break;
        case 39: set({3.285, 1.894, 1.275, 1.000, 0.783}, 3.769, 2.02, Gearbox::Manual, "W58 5MT"); break;
        case 40: set({3.794, 2.324, 1.624, 1.271, 1.000, 0.794}, 3.538, 2.02, Gearbox::Manual, "CD009 6MT"); break;
        case 41: set({3.066, 1.956, 1.428, 1.125, 0.914, 0.717}, 4.062, 2.02, Gearbox::Manual, "NSX 6MT"); break;
        case 42: set({3.307, 1.950, 1.360, 1.034, 0.787}, 4.266, 1.98, Gearbox::Manual, "H22 5MT"); break;
        case 43: set({3.230, 2.105, 1.458, 1.107, 0.848}, 4.400, 1.87, Gearbox::Manual, "S4C 5MT"); break;
        case 44: set({3.266, 1.880, 1.354, 1.027, 0.825, 0.659}, 4.764, 1.94, Gearbox::Manual, "K24 swap 6MT"); break;
        case 45: set({3.538, 2.238, 1.535, 1.162, 1.081, 0.902}, 3.941, 2.02, Gearbox::Manual, "GR Yaris 6MT"); s.finalRatios = {3.941, 3.941, 3.941, 3.941, 3.350, 3.350}; break;
        case 46: set({3.14, 2.05, 1.43, 1.10, 0.86, 0.68, 0.56}, 3.73, 2.12, Gearbox::DCT, "TR-9070 7DCT"); break;
        case 47: set({2.66, 1.82, 1.30, 1.00, 0.77, 0.50}, 3.31, 2.08, Gearbox::Manual, "TR6060 6MT"); break;
        case 48: set({2.66, 1.78, 1.30, 1.00, 0.80, 0.63}, 3.55, 2.04, Gearbox::Manual, "T56 6MT"); break;
        case 49: set({3.66, 2.43, 1.69, 1.31, 1.00, 0.65}, 3.55, 2.06, Gearbox::Manual, "MT82 6MT"); break;
        case 50: set({2.660, 1.780, 1.300, 1.000, 0.740, 0.500}, 3.73, 2.08, Gearbox::Manual, "T56 6MT"); break;
        case 51: set({2.91, 1.76, 1.22, 0.88, 0.65, 0.51, 0.40, 0.33}, 4.89, 2.08, Gearbox::DCT, "TR-9080 8DCT"); break;
        case 52: set({2.91, 1.76, 1.22, 0.88, 0.65, 0.51, 0.40, 0.33}, 5.56, 2.12, Gearbox::DCT, "TR-9080 8DCT"); break;
        case 53: set({2.44, 1.77, 1.34, 1.00}, 3.23, 2.14, Gearbox::Manual, "A833 4MT"); break;
        case 54: set({4.227, 2.528, 1.669, 1.226, 1.000, 0.828}, 3.62, 2.04, Gearbox::Manual, "S6S420G 6MT"); break;
        case 55: set({4.055, 2.396, 1.582, 1.192, 1.000, 0.872}, 3.85, 2.08, Gearbox::Manual, "GS6-53BZ 6MT"); break;
        case 56: set({3.985, 2.652, 1.806, 1.392, 1.159, 1.000, 0.833}, 3.62, 2.08, Gearbox::Sequential, "SMG III 7SMG"); break;
        case 57: set({3.91, 2.29, 1.58, 1.18, 0.94, 0.79, 0.62}, 3.44, 2.09, Gearbox::DCT, "PDK 7DCT"); break;
        case 58: set({3.75, 2.381, 1.700, 1.344, 1.114, 0.957, 0.844}, 4.188, 2.08, Gearbox::DCT, "PDK 7DCT"); break;
        case 59: set({2.92, 1.83, 1.31, 0.97, 1.04, 0.81}, 4.77, 2.02, Gearbox::DCT, "DQ250 6DCT"); s.finalRatios = {4.77, 4.77, 4.77, 4.77, 3.44, 3.44}; break;
        case 60: set({3.30, 1.94, 1.31, 1.03, 0.84}, 3.94, 1.99, Gearbox::Manual, "02A 5MT"); break;
        case 61: set({3.40, 2.19, 1.63, 1.29, 1.03, 0.84, 0.63}, 3.67, 2.10, Gearbox::DCT, "AMG SPEEDSHIFT 7DCT"); break;
        case 63: set({2.66, 1.78, 1.30, 1.00, 0.74, 0.50}, 3.73, 2.04, Gearbox::Manual, "T56 swap 6MT"); break;
        case 64: set({2.84, 1.55, 1.00, 0.70}, 3.55, 2.12, Gearbox::Auto, "4R70W 4AT"); s.converterStall = 2100; break;
        case 65: set({3.300, 1.900, 1.420, 1.000, 0.713, 0.609}, 3.685, 2.04, Gearbox::Auto, "U660E 6AT"); s.converterStall = 2250; break;
        case 66: set({5.61, 3.04, 1.67, 1.00, 0.73}, 3.54, 2.38, Gearbox::Manual, "NV4500 5MT"); break;
        case 67: set({3.97, 2.32, 1.52, 1.15, 0.86, 0.67}, 3.55, 2.42, Gearbox::Auto, "6R140 6AT"); s.converterStall = 1800; break;
        case 68: set({3.36, 2.07, 1.35, 1.00, 0.71, 0.57}, 3.45, 2.08, Gearbox::Manual, "TR6060 6MT"); break;
        case 69: set({2.66, 1.78, 1.30, 1.00, 0.74, 0.50}, 3.46, 2.05, Gearbox::Manual, "T56 6MT"); break;
    }
}

struct BuildPhysical { double litres, bore, stroke, compression, power, powerRpm, torque, torqueRpm; };
void physicalBuild(EngineSpec& s, int i) {
    const BuildPhysical jz{2.997, 86, 86, 8.5, 320, 5600, 427, 4000};
    const BuildPhysical rb26{2.568, 86, 73.7, 8.5, 280, 6800, 368, 4400};
    const BuildPhysical vr38{3.799, 95.5, 88.4, 9.0, 565, 6800, 633, 3300};
    const BuildPhysical k20{1.998, 86, 86, 11.0, 200, 7400, 193, 6000};
    const BuildPhysical fd{1.308, 0, 0, 9.0, 255, 6500, 294, 5000};
    const BuildPhysical evo{1.997, 85, 88, 8.8, 271, 6500, 370, 3500};
    const BuildPhysical hemi{6.166, 103.9, 90.9, 9.5, 707, 6000, 881, 4000};
    const BuildPhysical lt4{6.162, 103.25, 92, 10.0, 650, 6400, 881, 3600};
    const BuildPhysical rs3{2.480, 82.5, 92.8, 10.0, 400, 5850, 480, 1700};
    const BuildPhysical rb25{2.498, 86, 71.7, 8.5, 250, 6400, 294, 4800};
    const BuildPhysical ls1{5.665, 99, 92, 10.1, 350, 5600, 495, 4400};
    const BuildPhysical coyote{5.035, 92.2, 92.7, 11.0, 435, 6500, 542, 4250};
    const BuildPhysical rows[] = {
        jz, {2.568, 86, 73.7, 8.5, 280, 6800, 353, 4400}, {2.568, 86, 73.7, 8.5, 280, 6800, 392, 4400}, vr38, vr38, k20, fd,
        {1.962, 0, 0, 9.0, 280, 6500, 402, 3000}, evo,
        {1.997, 85, 88, 8.8, 286, 6500, 392, 3500},
        {2.457, 99.5, 79, 8.2, 300, 6000, 407, 4000},
        {5.327, 96, 92, 9.5, 295, 5200, 454, 4000}, hemi,
        {6.166, 103.9, 90.9, 9.5, 840, 6300, 1044, 4500}, hemi,
        {7.011, 104.8, 101.6, 11.0, 505, 6300, 637, 4800}, lt4, lt4,
        {2.979, 84, 89.6, 10.2, 431, 5500, 550, 1850},
        {2.993, 84, 90, 9.3, 503, 6250, 650, 2750}, rs3,
        {2.671, 81, 86.4, 9.3, 250, 5800, 350, 1850}, k20,
        {1.998, 86, 86, 11.5, 220, 8000, 206, 7000},
        {2.157, 87, 90.7, 11.1, 240, 7800, 220, 7000}, rb25, jz,
        {2.960, 87, 83, 8.5, 300, 6400, 384, 3600},
        {1.997, 85, 88, 8.5, 210, 6000, 290, 3000},
        {5.204, 84.5, 92.8, 12.7, 610, 8250, 560, 6500},
        {5.204, 84.5, 92.8, 12.5, 525, 8000, 530, 6500},
        {5.883, 102, 120, 17.2, 325, 2900, 813, 1600},
        {6.599, 103, 99, 16.8, 360, 3200, 881, 1600},
        {3.210, 89, 86, 10.5, 260, 6200, 315, 4500},
        {3.471, 89, 93, 10.5, 271, 6200, 344, 5000},
        {1.998, 86, 86, 8.5, 250, 6400, 275, 4800},
        {1.998, 86, 86, 8.5, 205, 6000, 275, 4000}, rb25, rb26,
        {2.997, 86, 86, 10.0, 225, 6000, 285, 4800},
        {3.498, 95.5, 81.4, 10.3, 287, 6200, 371, 4800},
        {3.179, 93, 78, 10.2, 290, 7100, 304, 5500},
        {2.157, 87, 90.7, 10.6, 220, 7200, 221, 6500},
        {1.595, 81, 77.4, 10.8, 185, 8200, 160, 7500},
        {2.354, 87, 99, 10.5, 200, 6800, 225, 4500},
        {1.618, 87.5, 89.7, 10.5, 261, 6500, 360, 3000},
        {5.163, 94, 93, 9.5, 760, 7300, 847, 5000},
        {5.812, 93.5, 105.8, 9.0, 662, 6250, 855, 4000},
        {4.601, 90.2, 90, 8.5, 390, 6000, 529, 3500}, coyote,
        {7.441, 104.8, 108, 9.0, 700, 6300, 850, 4500},
        {6.162, 103.25, 92, 11.5, 495, 6450, 637, 5150},
        {5.463, 104.25, 80, 12.5, 670, 8400, 624, 6300},
        {7.210, 109.7, 95.25, 9.7, 375, 4600, 651, 3200},
        {3.246, 87, 91, 11.5, 333, 7900, 355, 4900},
        {3.999, 92, 75.2, 12.0, 414, 8300, 400, 3900},
        {4.999, 92, 75.2, 12.0, 500, 7750, 520, 6100},
        {3.800, 102, 77.5, 9.8, 500, 6000, 650, 1950},
        {3.996, 102, 81.5, 13.3, 520, 8250, 470, 6000},
        {1.984, 82.5, 92.8, 9.6, 292, 5400, 380, 1800},
        {2.792, 81, 90.3, 10.0, 174, 5800, 235, 4200},
        {3.982, 83, 92, 10.5, 456, 6000, 600, 1600}, rs3, ls1, coyote,
        {3.456, 94, 83, 10.8, 268, 6200, 336, 4700},
        {5.883, 102, 120, 17.5, 160, 2500, 542, 1700},
        {6.700, 99, 108, 16.2, 400, 2800, 1085, 1600},
        {3.984, 92.26, 99.31, 8.8, 362, 5250, 533, 2000}, ls1
    };
    static_assert(sizeof(rows) / sizeof(rows[0]) == legacyStreetBuildCount, "physical data must cover each legacy street build");
    const auto& p = rows[i];
    s.litres = p.litres; s.bore = p.bore; s.stroke = p.stroke; s.compression = p.compression;
    s.powerHp = p.power; s.powerRpm = p.powerRpm; s.torqueNm = p.torque; s.torqueRpm = p.torqueRpm; s.torqueScale = 1;
    if (s.bore > 0 && s.stroke > 0) s.boreStroke = s.bore / s.stroke;
    s.torqueCurve.clear();
    if (s.torqueNm > 0 && s.powerRpm > s.torqueRpm && s.redline >= s.powerRpm) {
        const double atPower = std::min(s.torqueNm, s.powerHp * 745.7 / (2 * PI * s.powerRpm / 60));
        const double first = std::min(s.idle, s.torqueRpm * 0.5);
        const bool atLimit = s.redline == s.powerRpm;
        const double fourthRpm = atLimit ? s.torqueRpm + (s.powerRpm - s.torqueRpm) * 0.75 : s.powerRpm;
        const double fourthTorque = atLimit ? s.torqueNm + (atPower - s.torqueNm) * 0.75 : atPower;
        s.torqueCurve = {{first, s.torqueNm * (s.diesel ? 0.55 : 0.40)}, {s.torqueRpm * 0.60, s.torqueNm * 0.83},
                         {s.torqueRpm, s.torqueNm}, {fourthRpm, fourthTorque}, {s.redline, atLimit ? atPower : s.torqueNm * 0.74}};
    }
    if (i == 24 || i == 53) s.compression = 9.0;
    if (i == 49) s.compression = 10.5;
    if (i == 41) s.engineCode = "C32B";
    if (i == 15) s.engineCode = "LS7";
    if (i == 51) s.engineCode = "LT2";
    if (i == 52) s.engineCode = "LT6";
    s.modern = i != 53 && i != 66;
    if (i == 53) { s.limitStyle = Limit::Spark; s.limiterHz = 8; s.limiterDuty = 0.55; }
}

EngineSpec buildSpec(int i) {
    const StreetBuild& b = streetBuilds[i];
    EngineSpec s = specs()[b.base];
    if (b.stock >= 0) return s;
    s.name = b.name; s.mass = b.mass; s.grip = b.grip; s.drive = static_cast<Drive>(b.drive); s.physical = true;
    if (b.tuned) return tunedSpec(s, *b.tuned);
    physicalBuild(s, i);
    if (s.engineCode.empty()) {
        static const char* codes[] = {"2JZ-GTE", "RB26DETT", "RB26DETT", "VR38DETT", "VR38DETT", "K20A2", "13B-REW", "20B", "4G63", "4G63 MIVEC", "EJ257", "LM7", "HEMI 6.2", "HEMI Demon", "HEMI 6.2", "LS7", "LT4", "LT4", "S55", "S58", "DAZA", "APB", "K20A2", "K20A", "F22C", "RB25DET", "2JZ-GTE", "VG30DETT", "4G63T DSM", "5.2 FSI", "BUJ / CTYA", "6BT", "LBZ", "J32A2", "J35Z2", "SR20DET", "SR20DET", "RB25DET", "RB26DETT", "2JZ-GE", "VQ35DE", "C30A", "H22A", "B16B", "K24A2", "G16E-GTS", "Predator", "Trinity", "Terminator", "Coyote", "LSX 454", "LT2", "LT6", "440 Magnum", "S54", "S65", "S85", "997 Turbo", "GT3 RS", "EA888", "VR6", "M178", "DAZA", "LS1", "Coyote", "2GR-FE", "6BT 12V", "6.7 Scorpion", "Barra", "LS1"};
        s.engineCode = codes[i];
    }
    if (s.firingOrder.empty()) {
        const std::string code = s.engineCode;
        if (code == "2JZ-GTE" || code == "2JZ-GE" || code == "RB26DETT" || code == "RB25DET" || code == "VR6" || code == "S54" || code == "S55" || code == "S58") s.firingOrder = "1-5-3-6-2-4";
        else if (code == "VR38DETT" || code == "VQ35DE" || code == "VG30DETT") s.firingOrder = "1-2-3-4-5-6";
        else if (code == "S65") s.firingOrder = "1-5-4-8-7-2-6-3";
        else if (code == "S85") s.firingOrder = "1-6-5-10-2-7-3-8-4-9";
        else if (code == "HEMI 6.2" || code == "HEMI Demon" || code == "440 Magnum") s.firingOrder = "1-8-4-3-6-5-7-2";
        else if (code == "Coyote") s.firingOrder = "1-5-4-8-6-3-7-2";
        else if (code == "Predator") s.firingOrder = "1-5-4-8-3-7-2-6";
        else if (code == "Trinity" || code == "Terminator" || code == "6.7 Scorpion") s.firingOrder = "1-3-7-2-6-5-4-8";
        else if (code == "M178") s.firingOrder = "1-5-4-2-6-3-7-8"; // cross-plane; the Black Series LS2 is flat-plane
        else if (code == "Barra") s.firingOrder = "1-5-3-6-2-4";
        else if (code == "997 Turbo" || code == "GT3 RS") s.firingOrder = "1-6-2-4-3-5";
        else if (code == "C30A" || code == "C32B") s.firingOrder = "1-4-2-5-3-6";
        else if (code == "LT6") s.firingOrder = "1-4-3-8-7-6-5-2";
        else if (code == "6BT") s.firingOrder = "1-5-3-6-2-4";
        else if (code == "G16E-GTS") s.firingOrder = "1-2-3";
        else if (s.kind == Kind::Rotary) s.firingOrder = "rotary";
        else if (s.cyl.size() == 4) s.firingOrder = "1-3-4-2";
        else if (s.cyl.size() == 8) s.firingOrder = "1-8-7-2-6-5-4-3";
        else if (s.cyl.size() == 5) s.firingOrder = "1-2-4-5-3";
    }
    auto banks = [&](std::initializer_list<int> order) { int k = 0; for (const int bank : order) if (k < static_cast<int>(s.cyl.size())) s.cyl[k++].bank = bank; };
    if (i == 15 || i == 49 || i == 51 || i == 55 || i == 64) banks({0, 1, 0, 1, 1, 0, 1, 0});
    if (i == 46) banks({0, 1, 0, 1, 0, 1, 0, 1});
    if (i == 47 || i == 48) banks({0, 0, 1, 0, 1, 1, 0, 1});
    if (i == 61) banks({0, 1, 0, 0, 1, 0, 1, 1});
    if (s.induction.empty()) s.induction = s.diesel ? "diesel; turbocharged" : s.blown == Blown::Turbo ? "turbocharged; build-dependent boost" : s.blown == Blown::Roots ? "Roots supercharged" : s.blown == Blown::Centrifugal ? "centrifugal supercharged" : "naturally aspirated";
    if (s.exhaustCharacter.empty()) s.exhaustCharacter = s.blurb;
    if (s.limiterHz <= 0) s.limiterHz = s.diesel ? 8 : 16;
    if (s.rattle <= 0) s.rattle = s.diesel ? 0.7 : 0.4;
    if (s.drone <= 0) s.drone = s.diesel ? 0.6 : 0.3;
    if (s.shiftUp >= 0.975) s.shiftUp = 0.96;
    const double baseBoost = s.boostBar;
    const Blown baseBlown = s.blown;
    if (b.boost > 0 && s.blown != Blown::Roots && s.blown != Blown::Centrifugal) { s.blown = Blown::Turbo; s.boostBar = b.boost; s.spool = 0.85 + b.boost * 0.20; if (s.bov == Valve::None || s.bov == Valve::Flutter) s.bov = Valve::BlowOff; s.whistle = 1.1; }
    if ((b.flags & 8) && b.boost > 0) s.boostBar = b.boost;
    if (s.torqueNm > 0 && b.boost > 0 && (baseBlown == Blown::None || b.boost > baseBoost))
        s.torqueScale = baseBlown == Blown::None ? 1 + b.boost * 0.50 : 1 + (b.boost - baseBoost) * 0.35;
    if (b.shift > 0) s.shiftTime = b.shift;
    if (b.spool > 0) s.spool = b.spool;
    if (b.flags & 1) s.launchCtl = true;
    if (b.flags & 2) { s.antilag = std::max(s.antilag, 0.6); s.crackle = std::max(s.crackle, 0.75); }
    if (b.flags & 4) { s.converter = true; s.gearbox = Gearbox::Auto; }
    buildTransmission(s, i);
    if (i == 53) { s.modern = false; s.limitStyle = Limit::Spark; s.limiterHz = 8; s.limiterDuty = 0.55; }
    if (i == 66) s.modern = false;
    if (b.flags & 4) { s.converter = true; s.gearbox = Gearbox::Auto; }
    for (auto& p : s.exhaust) { p.len *= b.pipe; p.dia *= b.diameter; }
    for (auto& c : s.cyl) c.headerLen *= b.pipe;
    if (i == 0 || i == 26) s.induction = "single turbo swap; big single";
    if (i == 11) s.induction = "LM7 5.3 single turbo swap; assumed";
    if (i == 39) s.induction = "2JZ-GE block; turbo conversion assumed";
    if (i == 0 || i == 11 || i == 26) { s.antilag = 0.65; s.crackle = 0.85; s.launchCtl = true; }
    if (i == 13) { s.converter = true; s.gearbox = Gearbox::Auto; s.launchCtl = true; }
    if (i == 29 || i == 30) { s.crackle = 0.75; s.antilag = 0.5; }
    if (i == 33 || i == 34) { s.crackle = 0.8; s.antilag = 0.45; s.launchCtl = true; }
    return s;
}
void applyStreet(Engine& e) {
    for (int k = 0; k < static_cast<int>(streetControls.size()); ++k) e.webSet(k, streetControls[k]);
    if (selectedBuild >= 0) { const StreetBuild& b = streetBuilds[selectedBuild]; e.webSet(16, b.curve); e.webSet(17, b.hang); }
    else if (streetControls[0] && streetControls[16] == 0 && streetControls[17] == 0) {
        e.webSet(16, clampLive((e.spec.pedalTime - 0.18) * 0.55, -0.08, 0.16));
        const double hang = e.spec.gearbox == Gearbox::DCT ? 0.25 : e.spec.gearbox == Gearbox::Sequential ? 0.06 : 0.12;
        e.webSet(17, clampLive(hang + e.spec.inertia * 0.18, 0.06, 0.55));
    }
    e.webBudget(layerBudget);
}
void selectSpec(const EngineSpec& s) {
    eng = std::make_unique<Engine>(s); eng->start(); eng->setValveMode(valveMode); applyStreet(*eng);
    studio.mic = 0; studio.volume = 0.85;
    splitStudio.resetWeb(); splitStudio.mic = 0; splitStudio.volume = 0.85; splitStudio.separateLayers = true;
    pedalGas = pedalBrake = pedalClutch = 0;
}

// ---- traffic: the cars around you (engine-core.hpp section 8) ----
Traffic traffic;
TrafficSound trafficSound;
std::vector<TrafficVoice> trafficVoices;
bool trafficOn = false;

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
int fo_build_count() { return streetBuildCount; }
const char* fo_build_name(int i) { return i >= 0 && i < streetBuildCount ? streetBuilds[i].name : ""; }
int fo_build_base(int i) { return i >= 0 && i < streetBuildCount ? streetBuilds[i].base : -1; }
int fo_build_category(int i) { return i >= 0 && i < streetBuildCount ? streetBuilds[i].category : -1; }
int fo_build_tier(int i) { return i >= 0 && i < streetBuildCount ? streetBuilds[i].tier : 0; }
int fo_build_drive(int i) { return i >= 0 && i < streetBuildCount ? streetBuilds[i].drive : -1; }
float fo_build_mass(int i) { return i >= 0 && i < streetBuildCount ? static_cast<float>(streetBuilds[i].mass) : 0; }

const char* fo_name(int i) {
    return (i >= 0 && i < static_cast<int>(specs().size())) ? specs()[i].name.c_str() : "";
}

float fo_redline() { return eng ? static_cast<float>(eng->spec.redline) : 0; }

int fo_gearbox() {
    if (!eng || eng->spec.propeller) return -1;
    return static_cast<int>(eng->spec.gearbox);
}

int fo_gears() { return eng ? eng->spec.gears : 0; }
float fo_spec_info(int k) {
    if (!eng) return 0; const auto& s = eng->spec;
    switch (k) {
        case 0: return s.physical; case 1: return s.bore; case 2: return s.stroke; case 3: return s.powerHp; case 4: return s.powerRpm;
        case 5: return s.torqueNm; case 6: return s.torqueRpm; case 7: return s.finalDrive; case 8: return s.tire; case 9: return s.transfer;
        case 10: return s.limiterRpm > 0 ? s.limiterRpm : s.redline; case 11: return s.limiterHz; case 12: return s.limiterDuty;
        case 13: return s.launchTarget; case 14: return s.converterStall; case 15: return s.shiftUp; case 16: return s.shiftDown;
        case 17: return s.shiftCooldown; case 18: return s.rattle; case 19: return s.drone; case 20: return s.gears; case 21: return static_cast<int>(s.gearbox);
        case 22: return s.modern; case 23: return s.litres; case 24: return s.compression; case 25: return s.idle; case 26: return s.redline;
        case 27: return s.torqueScale; case 28: return s.powerHp * s.torqueScale; case 29: return s.torqueNm * s.torqueScale; case 30: return s.transferIncluded; case 31: return s.mass; case 32: return s.grip; case 33: return s.cdA;
        case 40: { double d = 0; for (const auto& p : s.exhaust) d += p.dia; return s.exhaust.empty() ? 0.06 : d / s.exhaust.size(); }
        default: return 0;
    }
}
const char* fo_spec_text(int k) {
    if (!eng) return ""; const auto& s = eng->spec;
    switch (k) { case 0: return s.engineCode.c_str(); case 1: return s.firingOrder.c_str(); case 2: return s.induction.c_str(); case 3: return s.exhaustCharacter.c_str(); case 4: return s.gearboxCode.c_str(); case 5: return s.blurb.c_str(); case 6: return s.name.c_str(); default: return ""; }
}
float fo_ratio(int g) {
    if (!eng || g < 1 || g > eng->spec.gears) return 0;
    const auto& s = eng->spec; return static_cast<int>(s.ratios.size()) == s.gears ? s.ratios[g - 1] : 0;
}
float fo_final_ratio(int g) {
    if (!eng || g < 1 || g > eng->spec.gears) return 0; const auto& s = eng->spec;
    return !s.finalRatios.empty() ? s.finalRatios[std::min(g - 1, static_cast<int>(s.finalRatios.size()) - 1)] : s.finalDrive;
}
int fo_curve_count() { return eng ? static_cast<int>(eng->spec.torqueCurve.size()) : 0; }
float fo_curve(int i, int field) {
    if (!eng || i < 0 || i >= static_cast<int>(eng->spec.torqueCurve.size())) return 0;
    const auto& s = eng->spec; const auto& p = s.torqueCurve[i]; return field == 1 ? p.torque : field == 2 ? p.torque * s.torqueScale : p.rpm;
}

void fo_select(int i) {
    if (i < 0 || i >= static_cast<int>(specs().size())) return;
    selected = i; selectedBuild = -1; selectSpec(specs()[i]);
}
void fo_build_select(int i) {
    if (i < 0 || i >= streetBuildCount) return;
    selectedBuild = i; selected = streetBuilds[i].base; selectSpec(buildSpec(i));
}
void fo_tune_set(int k, float v) { if (eng) eng->tuneSet(k, v); }
void fo_ai_tune_set(int k, float v) { if (aiEng) aiEng->tuneSet(k, v); }
float fo_tune_get(int k) { return eng ? static_cast<float>(eng->tuneGet(k)) : 0; }
int fo_build_stock(int i) { return i >= 0 && i < streetBuildCount ? streetBuilds[i].stock : -1; }
int fo_build_tuned(int i) { return i >= 0 && i < streetBuildCount && streetBuilds[i].tuned ? 1 : 0; }
const char* fo_build_text(int i, int k) {
    if (i < 0 || i >= streetBuildCount) return ""; const auto& b = streetBuilds[i];
    if (b.stock >= 0) { const auto& c = stockCars[b.stock]; return k == 0 ? c.note : k == 1 ? c.source : k == 2 ? c.gearbox : ""; }
    if (b.tuned) { const auto& t = *b.tuned; return k == 0 ? t.fuelName : k == 1 ? t.tireName : k == 2 ? t.exhaust : k == 3 ? t.limiter : k == 4 ? t.note : k == 5 ? t.gearbox : ""; }
    return "";
}
void fo_street_set(int k, float v) {
    if (k < 0 || k >= static_cast<int>(streetControls.size())) return;
    if (k != 18) streetControls[k] = v;
    if (eng) eng->webSet(k, v);
}
float fo_street_get(int k) {
    if (!eng) return 0;
    if (k == 47) return eng->telemetry().cut ? 1 : 0;
    if (k == 48) return eng->telemetry().shifting ? 1 : 0;
    return static_cast<float>(eng->webGet(k));
}
void fo_layer_budget(int v) { layerBudget = v < 0 ? 0 : (v > 3 ? 3 : v); if (eng) eng->webBudget(layerBudget); }
float fo_firing_phase() { return eng ? static_cast<float>(eng->firingPhase()) : 0; }
int fo_firing_events() { return eng ? eng->firingEvents() : 0; }
float fo_cycle() { return eng ? static_cast<float>(eng->crankCycle()) : 720; }
int fo_cylinder_info(float* out, int n) {
    if (!eng) return 0;
    const int count = std::min(n, static_cast<int>(eng->spec.cyl.size()));
    for (int i = 0; i < count; ++i) { const auto& c = eng->spec.cyl[i]; out[i * 3] = static_cast<float>(c.fireDeg); out[i * 3 + 1] = static_cast<float>(c.headerLen); out[i * 3 + 2] = static_cast<float>(c.bank); }
    return count;
}
int fo_simd() { return
#if defined(__wasm_simd128__)
    1;
#else
    0;
#endif
}
void fo_pulse_wave(float* out, int n) {
    if (!eng || n < 1) return;
    const auto& s = eng->spec;
    double len = 0, dia = 0; for (const auto& p : s.exhaust) { len += p.len; dia += p.dia; }
    if (!s.exhaust.empty()) dia /= s.exhaust.size(); else dia = 0.06;
    const double resonance = 0.42 + std::min(1.4, len * 0.38) + dia * 3.0;
    const int cyl = std::max(1, static_cast<int>(s.cyl.size()));
    const double cycle = eng->crankCycle();
    for (int j = 0; j < n; ++j) {
        const double ph = j * 2.0 * PI / n; float sum = 0;
#if defined(__wasm_simd128__)
        v128_t lanes = wasm_f32x4_splat(0);
        for (int c = 0; c < cyl; c += 4) {
            float q[4] = {0, 0, 0, 0};
            for (int k = 0; k < 4 && c + k < cyl; ++k) {
                const auto& cylSpec = s.cyl[c + k]; const double a = ph - cylSpec.fireDeg * 2.0 * PI / cycle - cylSpec.headerLen * 0.35;
                const double x = (1 + std::cos(a)) * 0.5, x2 = x * x, x4 = x2 * x2;
                q[k] = static_cast<float>(x4 * x4 * 0.9 + std::sin(a * 2 + resonance) * 0.08 - 0.14);
            }
            lanes = wasm_f32x4_add(lanes, wasm_v128_load(q));
        }
        float v[4]; wasm_v128_store(v, lanes); sum = v[0] + v[1] + v[2] + v[3];
#else
        for (int c = 0; c < cyl; ++c) {
            const auto& cylSpec = s.cyl[c]; const double a = ph - cylSpec.fireDeg * 2.0 * PI / cycle - cylSpec.headerLen * 0.35;
            const double x = (1 + std::cos(a)) * 0.5, x2 = x * x, x4 = x2 * x2;
            sum += static_cast<float>(x4 * x4 * 0.9 + std::sin(a * 2 + resonance) * 0.08 - 0.14);
        }
#endif
        out[j] = sum / cyl;
    }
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
float fo_boost_max() { return eng ? static_cast<float>(eng->spec.boostBar) : 0; }
int fo_bov() { return eng ? static_cast<int>(eng->spec.bov) : 0; }
float fo_idle() { return eng ? static_cast<float>(eng->spec.idle) : 0; }
float fo_crackle_tune() { return eng ? static_cast<float>(eng->spec.crackle) : 0; }
int fo_blown() { return eng ? static_cast<int>(eng->spec.blown) : 0; }
int fo_cylinders() { return eng ? static_cast<int>(eng->spec.cyl.size()) : 0; }
int fo_diesel() { return eng && eng->spec.diesel ? 1 : 0; }
int fo_kind() { return eng ? static_cast<int>(eng->spec.kind) : 0; }
int fo_propeller() { return eng && eng->spec.propeller ? 1 : 0; }
int fo_flap() { return eng && eng->spec.flap ? 1 : 0; }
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
    if (traffic.pass != 0) trafficSound.pass(traffic.pass);
    traffic.voices(trafficVoices);
    return crashed ? 1 : 0;
}

int fo_traffic_count() { return trafficOn ? static_cast<int>(traffic.cars.size()) : 0; }

void fo_traffic_steer(int dir) {
    if (!trafficOn) return;
    const int crashes = traffic.crashes, near = traffic.nearMisses;
    traffic.steer(dir);
    if (traffic.crashes != crashes) trafficSound.crash();
    if (traffic.nearMisses != near) trafficSound.chime();
}

// The traffic sound on its own (interleaved stereo), for hosts that mix it themselves.
void fo_traffic_audio(float* out, int frames) {
    std::memset(out, 0, sizeof(float) * 2 * frames);
    if (trafficOn) trafficSound.render(trafficVoices, out, frames);
}

void fo_traffic_score(float* out) {
    out[0] = static_cast<float>(traffic.score);
    out[1] = static_cast<float>(traffic.combo);
    out[2] = static_cast<float>(traffic.nearMisses);
    out[3] = static_cast<float>(traffic.meLat);
}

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
    out[8] = (c.racer ? 1.0f : 0.0f) + (c.lights ? 2.0f : 0.0f) + (c.signal < 0 ? 4.0f : 0.0f) + (c.signal > 0 ? 8.0f : 0.0f) + (c.horn > 0 ? 16.0f : 0.0f);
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
    if (aiIdx >= static_cast<int>(specs().size()) || aiIdx < -streetBuildCount) return;
    const EngineSpec s = aiIdx < 0 ? buildSpec(-aiIdx - 1) : specs()[aiIdx];
    aiEng = std::make_unique<Engine>(s);
    aiEng->start(); aiEng->webSet(0, streetControls[0]); aiEng->webSet(12, streetControls[12]); aiEng->webSet(13, streetControls[13]);
    if (aiIdx < 0) { const StreetBuild& b = streetBuilds[-aiIdx - 1]; aiEng->webSet(16, b.curve); aiEng->webSet(17, b.hang); }
    if (s.gears > 1 && aiEng->telemetry().gear == 0) aiEng->userShift(+1);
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
float fo_ai_get(int field) {
    if (!aiEng) return 0;
    const auto t = aiEng->telemetry(); const auto& s = aiEng->spec;
    switch (field) {
        case 0: return static_cast<float>(t.throttle); case 1: return static_cast<float>(t.pedal);
        case 2: return static_cast<float>(s.idle); case 3: return static_cast<float>(s.blown);
        case 4: return static_cast<float>(s.cyl.size()); case 5: return static_cast<float>(s.kind);
        case 6: return s.diesel ? 1 : 0; case 7: return t.running ? 1 : 0;
        case 8: return static_cast<float>(aiEng->webGet(16)); case 9: return static_cast<float>(aiEng->webGet(2));
        case 10: return static_cast<float>(aiEng->webGet(37)); case 11: return static_cast<float>(aiEng->webGet(38));
        case 12: return static_cast<float>(aiEng->webGet(39)); case 13: return t.shifting ? 1 : 0;
        case 14: return t.cut ? 1 : 0; case 15: return aiEng->valveOpenNow() ? 1 : 0;
        case 16: return static_cast<float>(t.boost); case 17: return static_cast<float>(s.boostBar);
        case 18: return static_cast<float>(s.bov); case 19: return static_cast<float>(s.crackle);
        case 20: return s.propeller ? 1 : 0; case 21: return s.flap ? 1 : 0;
        case 22: return static_cast<float>(aiEng->webGet(46)); default: return 0;
    }
}

int fo_raceable(int i) {
    if (i >= static_cast<int>(specs().size()) || i < -streetBuildCount) return 0;
    const EngineSpec& s = i < 0 ? specs()[streetBuilds[-i - 1].base] : specs()[i];
    return (!s.propeller && !s.flap && s.gears > 1) ? 1 : 0;
}

}  // extern "C"
