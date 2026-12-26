#pragma once
#include <string>
#include <vector>
#include "../car-data.hpp"

// 0 rear, 1 front, 2 AWD; flags: 1 launch control, 2 antilag, 4 automatic, 8 tune blower.
enum BuildCategory { Jdm, Us, Euro, Sleeper, Diesel, Aus, Drift, Track, Rally, Drag, Screamer, Swap };
struct StreetBuild {
    const char* name; int base; double boost, mass, grip, pipe, diameter, curve, hang; int drive;
    int category = Jdm, tier = 2; double shift = 0, spool = 0; int flags = 0; const TunedCar* tuned = nullptr; int stock = -1;
};
static const StreetBuild legacyStreetBuilds[] = {
    {"MK4 Supra 2JZ Big Single", 21, 2.20, 1510, 0.82, 1.18, 1.15, 0.18, 0.20, 0, Jdm, 3},
    {"R32 GT-R RB26", 22, 1.15, 1430, 1.02, 0.93, 0.95, 0.05, 0.15, 2, Jdm, 2},
    {"R34 GT-R RB26", 22, 1.35, 1560, 1.08, 0.98, 1.04, 0.08, 0.20, 2, Jdm, 2},
    {"R35 GT-R VR38", 66, 1.45, 1740, 1.15, 1.06, 1.08, 0.10, 0.24, 2, Jdm, 3},
    {"GT-R Alpha", 66, 2.10, 1700, 1.20, 1.15, 1.18, 0.18, 0.28, 2, Jdm, 4},
    {"Turbo K Civic", 99, 1.35, 1220, 0.75, 0.85, 1.10, 0.22, 0.15, 1, Jdm, 2},
    {"FD RX-7 13B", 28, 1.35, 1280, 0.80, 1.08, 1.10, 0.12, 0.10, 0, Jdm, 2},
    {"FD RX-7 20B", 29, 1.75, 1320, 0.86, 1.12, 1.17, 0.18, 0.14, 0, Jdm, 3},
    {"Evo VIII 4G63", 73, 1.15, 1400, 1.00, 0.94, 1.04, 0.10, 0.22, 2, Jdm, 2},
    {"Evo IX 4G63", 106, 1.35, 1410, 1.05, 0.98, 1.08, 0.12, 0.25, 2, Jdm, 2},
    {"WRX STI Boxer", 92, 1.20, 1510, 1.02, 1.08, 1.05, 0.08, 0.24, 2, Jdm, 2},
    {"Foxbody Turbo LS", 112, 1.65, 1360, 0.72, 1.08, 1.18, 0.20, 0.18, 0, Us, 3},
    {"Hellcat Street", 32, 1.20, 2000, 0.86, 1.04, 1.08, 0.10, 0.30, 0, Us, 2},
    {"Demon Transbrake", 80, 1.35, 1940, 1.18, 1.05, 1.10, 0.08, 0.30, 0, Us, 3},
    {"Trackhawk Hellcat", 32, 1.25, 2430, 1.08, 1.18, 1.10, 0.06, 0.28, 2, Us, 3},
    {"C6 Corvette Z06", 30, 0, 1420, 0.98, 0.95, 1.05, 0.04, 0.15, 0, Us, 1},
    {"C7 Corvette Z06", 63, 1.05, 1590, 1.05, 1.00, 1.10, 0.10, 0.22, 0, Us, 2},
    {"Camaro ZL1 LT4", 79, 1.15, 1770, 1.00, 1.05, 1.12, 0.08, 0.22, 0, Us, 2},
    {"BMW M3 S55", 77, 1.20, 1540, 0.95, 0.98, 1.08, 0.08, 0.30, 0, Euro, 2},
    {"BMW M4 S58", 65, 1.35, 1660, 1.00, 1.02, 1.10, 0.12, 0.32, 0, Euro, 2},
    {"Audi RS3 Five", 76, 1.25, 1510, 1.08, 0.95, 1.05, 0.08, 0.25, 2, Euro, 2},
    {"Audi S4 Biturbo", 93, 1.20, 1690, 1.06, 1.05, 1.08, 0.06, 0.28, 2, Euro, 2},
    {"Acura RSX K-Swap", 99, 0, 1250, 0.75, 0.88, 1.05, 0.10, 0.12, 1, Jdm, 1},
    {"Integra Type R K", 101, 0, 1180, 0.76, 0.82, 1.02, 0.08, 0.10, 1, Jdm, 1},
    {"Turbo S2000 F22C", 86, 1.25, 1300, 0.82, 0.90, 1.10, 0.18, 0.16, 0, Jdm, 2},
    {"240SX RB25 Swap", 75, 1.35, 1260, 0.72, 1.10, 1.12, 0.16, 0.20, 0, Jdm, 2},
    {"240SX 2JZ Swap", 21, 1.65, 1320, 0.74, 1.13, 1.15, 0.20, 0.22, 0, Jdm, 3},
    {"300ZX Twin Turbo", 94, 1.15, 1500, 0.82, 1.05, 1.08, 0.08, 0.18, 0, Jdm, 2},
    {"Eclipse GSX 4G63", 105, 1.15, 1370, 0.97, 0.98, 1.08, 0.10, 0.22, 2, Jdm, 2},
    {"Huracan UGR TT", 103, 1.65, 1570, 1.18, 1.12, 1.18, 0.15, 0.24, 2, Euro, 4},
    {"R8 UGR Twin Turbo", 104, 1.65, 1630, 1.17, 1.10, 1.18, 0.15, 0.24, 2, Euro, 4},
    {"Cummins 5.9 Street", 40, 1.45, 2500, 0.85, 1.35, 1.25, 0.12, 0.15, 0, Diesel, 2},
    {"Duramax Diesel", 96, 1.35, 2600, 0.88, 1.30, 1.22, 0.10, 0.15, 0, Diesel, 2},
    {"Ace TL J-Series", 97, 1.15, 1600, 0.82, 1.08, 1.12, 0.18, 0.20, 1, Sleeper, 2},
    {"Ace Accord J-Series", 98, 1.20, 1550, 0.80, 1.10, 1.12, 0.20, 0.22, 1, Sleeper, 2},
    {"Silvia S15 SR20", 72, 1.30, 1250, 0.78, 0.94, 1.09, 0.11, 0.18, 0, Jdm, 2, 0.21, 1.08, 1},
    {"180SX SR20", 107, 1.10, 1190, 0.74, 1.06, 1.06, 0.16, 0.14, 0, Jdm, 2, 0.27, 0.92, 0},
    {"Skyline R33 RB25", 75, 1.20, 1380, 0.83, 1.03, 1.10, 0.09, 0.21, 0, Jdm, 2, 0.26, 1.15, 1},
    {"Skyline R33 RB26", 22, 1.45, 1510, 1.06, 1.02, 1.08, 0.07, 0.22, 2, Jdm, 3, 0.25, 1.25, 1},
    {"Lexus SC300 2JZ", 113, 1.80, 1560, 0.80, 1.14, 1.16, 0.15, 0.25, 0, Jdm, 3, 0.24, 1.50, 3},
    {"350Z VQ35", 109, 0, 1480, 0.87, 0.92, 1.04, 0.05, 0.13, 0, Jdm, 1, 0.23, 0, 0},
    {"NSX NA VTEC", 45, 0, 1370, 0.97, 0.90, 1.02, 0.02, 0.10, 0, Jdm, 1, 0.19, 0, 0},
    {"Honda Prelude H22", 85, 0, 1300, 0.75, 0.87, 1.03, 0.10, 0.13, 1, Jdm, 1, 0.24, 0, 0},
    {"Civic B16 Track", 82, 0, 1040, 0.79, 0.78, 1.08, 0.13, 0.08, 1, Jdm, 2, 0.18, 0, 0},
    {"EG Civic K24", 100, 0, 1070, 0.77, 0.86, 1.07, 0.11, 0.11, 1, Jdm, 2, 0.20, 0, 0},
    {"GR Yaris Rally", 59, 1.50, 1290, 1.15, 0.97, 1.12, 0.10, 0.20, 2, Jdm, 3, 0.14, 1.05, 3},
    {"Mustang GT500 Predator", 60, 1.35, 1870, 0.94, 1.04, 1.12, 0.08, 0.27, 0, Us, 3, 0.10, 0, 9},
    {"Mustang GT500 Trinity", 61, 1.25, 1760, 0.88, 1.08, 1.13, 0.12, 0.19, 0, Us, 2, 0.23, 0, 9},
    {"Cobra Terminator", 62, 1.15, 1690, 0.86, 1.10, 1.10, 0.13, 0.18, 0, Us, 2, 0.24, 0, 9},
    {"Mustang Procharged", 88, 1.20, 1620, 0.86, 1.12, 1.14, 0.14, 0.21, 0, Us, 3, 0.22, 0, 9},
    {"Camaro LSX", 102, 2.10, 1630, 0.91, 1.20, 1.22, 0.20, 0.26, 0, Us, 4, 0.18, 1.65, 3},
    {"C8 Corvette LT2", 81, 0, 1530, 1.05, 0.94, 1.07, 0.04, 0.22, 0, Us, 1, 0.10, 0, 1},
    {"C8 Z06 NA", 64, 0, 1560, 1.08, 0.92, 1.08, 0.04, 0.24, 0, Us, 2, 0.10, 0, 1},
    {"Dodge 440 Magnum", 91, 1.20, 1690, 0.83, 1.25, 1.18, 0.20, 0.24, 0, Us, 3, 0.20, 0, 9},
    {"BMW E46 M3 S54", 35, 0, 1420, 0.93, 0.91, 1.04, 0.05, 0.14, 0, Euro, 1, 0.22, 0, 0},
    {"BMW E92 M3 S65", 34, 0, 1580, 0.97, 0.94, 1.06, 0.04, 0.20, 0, Euro, 1, 0.13, 0, 0},
    {"BMW M5 S85", 67, 0, 1820, 0.99, 1.00, 1.12, 0.06, 0.25, 0, Euro, 2, 0.13, 0, 1},
    {"Porsche 911 Turbo", 48, 1.30, 1600, 1.15, 0.97, 1.10, 0.06, 0.28, 2, Euro, 2, 0.08, 1.08, 1},
    {"Porsche GT3 RS", 47, 0, 1460, 1.10, 0.88, 1.05, 0.03, 0.18, 0, Euro, 2, 0.10, 0, 0},
    {"Golf R 2.0", 38, 1.20, 1470, 1.05, 0.95, 1.07, 0.08, 0.25, 2, Euro, 2, 0.09, 1.05, 1},
    {"VW Golf VR6", 37, 0, 1350, 0.80, 1.10, 1.09, 0.08, 0.17, 1, Euro, 1, 0.23, 0, 0},
    {"AMG GT Biturbo", 78, 1.40, 1620, 1.02, 1.03, 1.13, 0.11, 0.30, 0, Euro, 3, 0.10, 1.20, 1},
    {"Audi RS3 Stage 2", 76, 1.55, 1530, 1.10, 1.02, 1.12, 0.13, 0.29, 2, Euro, 3, 0.12, 1.22, 3},
    {"Volvo 240 Turbo LS", 108, 1.45, 1320, 0.70, 1.15, 1.14, 0.20, 0.19, 0, Sleeper, 3, 0.25, 1.25, 3},
    {"Crown Vic Coyote", 31, 0, 1820, 0.80, 1.10, 1.12, 0.10, 0.18, 0, Sleeper, 2, 0.24, 0, 4},
    {"Camry V6 Turbo", 95, 1.35, 1580, 0.77, 1.13, 1.10, 0.17, 0.22, 1, Sleeper, 3, 0.23, 1.20, 3},
    {"Cummins 12V Sleeper", 110, 1.85, 2380, 0.89, 1.42, 1.30, 0.16, 0.17, 0, Diesel, 3, 0.38, 1.65, 0},
    {"Power Stroke Tow Rig", 111, 1.20, 2850, 0.94, 1.33, 1.24, 0.08, 0.16, 2, Diesel, 2, 0.32, 1.25, 4},
    {"Falcon Barra 1000", 39, 2.10, 1660, 0.90, 1.24, 1.21, 0.19, 0.29, 0, Aus, 4, 0.20, 1.70, 3},
    {"Holden Commodore LS", 108, 1.35, 1650, 0.86, 1.12, 1.14, 0.14, 0.23, 0, Aus, 2, 0.24, 1.20, 1}
};
static constexpr int legacyStreetBuildCount = sizeof(legacyStreetBuilds) / sizeof(legacyStreetBuilds[0]);
static std::vector<StreetBuild> makeStreetBuilds() {
    std::vector<StreetBuild> out(legacyStreetBuilds, legacyStreetBuilds + legacyStreetBuildCount);
    auto stock = [&](int from, int to) { for (int i = from; i < to; ++i) {
        const auto& c = stockCars[i]; StreetBuild b{}; b.name = c.name; b.base = carEngineOffset + i; b.boost = 0; b.mass = c.mass; b.grip = c.grip; b.pipe = b.diameter = 1; b.curve = 0; b.hang = c.gearboxType == CarManual ? 0.12 : 0.25; b.drive = c.drive; b.category = c.category; b.tier = 1; b.shift = c.gearboxType == CarDct ? 0.09 : c.gearboxType == CarSequential ? 0.075 : c.gearboxType == CarAuto ? 0.26 : 0.23; b.spool = c.spool; b.flags = c.gearboxType == CarAuto ? 4 : 0; b.stock = i; out.push_back(b);
    } };
    auto tuned = [&](int from, int to) { for (int i = from; i < to; ++i) {
        const auto& t = tunedCars[i]; StreetBuild b{}; b.name = t.name; b.base = t.base < 0 ? -t.base - 1 : carEngineOffset + t.base; b.boost = t.boost; b.mass = t.mass; b.grip = t.grip; b.pipe = t.pipe; b.diameter = t.diameter; b.curve = 0.12; b.hang = 0.20; b.drive = t.drive; b.category = t.category; b.tier = t.tier; b.shift = t.shift; b.spool = t.spool; b.flags = (t.two > 0 ? 1 : 0) | (t.als ? 2 : 0) | (t.gearboxType == CarAuto ? 4 : 0) | 8; b.tuned = &t; out.push_back(b);
    } };
    stock(0, firstStockCount); tuned(0, firstTunedCount); stock(firstStockCount, stockCarCount); tuned(firstTunedCount, tunedCarCount);   // new ones last: saved tunes go by number
    return out;
}
static const std::vector<StreetBuild> streetBuilds = makeStreetBuilds();
static const int streetBuildCount = static_cast<int>(streetBuilds.size());
