#pragma once
#include "../engine-core.hpp"
#include "street-builds.hpp"

// Shared by the native terminal and the WebAssembly ABI. Stock wrappers use the
// exact native engine; tuned and legacy builds are separate from native IDs.
namespace fo_build {
inline void transmission(EngineSpec& s, int i) {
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

struct Physical { double litres, bore, stroke, compression, power, powerRpm, torque, torqueRpm; };
inline void physical(EngineSpec& s, int i) {
    const Physical jz{2.997, 86, 86, 8.5, 320, 5600, 427, 4000};
    const Physical rb26{2.568, 86, 73.7, 8.5, 280, 6800, 368, 4400};
    const Physical vr38{3.799, 95.5, 88.4, 9.0, 565, 6800, 633, 3300};
    const Physical k20{1.998, 86, 86, 11.0, 200, 7400, 193, 6000};
    const Physical fd{1.308, 0, 0, 9.0, 255, 6500, 294, 5000};
    const Physical evo{1.997, 85, 88, 8.8, 271, 6500, 370, 3500};
    const Physical hemi{6.166, 103.9, 90.9, 9.5, 707, 6000, 881, 4000};
    const Physical lt4{6.162, 103.25, 92, 10.0, 650, 6400, 881, 3600};
    const Physical rs3{2.480, 82.5, 92.8, 10.0, 400, 5850, 480, 1700};
    const Physical rb25{2.498, 86, 71.7, 8.5, 250, 6400, 294, 4800};
    const Physical ls1{5.665, 99, 92, 10.1, 350, 5600, 495, 4400};
    const Physical coyote{5.035, 92.2, 92.7, 11.0, 435, 6500, 542, 4250};
    const Physical rows[] = {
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

inline EngineSpec spec(int i, const std::vector<EngineSpec>& engines) {
    const StreetBuild& b = streetBuilds[i];
    EngineSpec s = engines[b.base];
    if (b.stock >= 0) return s;
    s.name = b.name; s.mass = b.mass; s.grip = b.grip; s.drive = static_cast<Drive>(b.drive); s.physical = true;
    if (b.tuned) return tunedSpec(s, *b.tuned);
    physical(s, i);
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
        else if (code == "M178") s.firingOrder = "1-5-4-2-6-3-7-8";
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
    transmission(s, i);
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
inline std::vector<EngineSpec> all(const std::vector<EngineSpec>& engines) {
    std::vector<EngineSpec> out; out.reserve(streetBuildCount); for (int i = 0; i < streetBuildCount; ++i) out.push_back(spec(i, engines)); return out;
}
}
