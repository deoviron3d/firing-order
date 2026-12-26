// =============================================================================
//  FIRING ORDER  -  engine core: the platform-independent simulation (sections 1-7)
//  SPDX-License-Identifier: MIT
// =============================================================================
//
//  Everything here is pure C++17 with no operating-system calls: the engine
//  simulation, the 245 engine descriptions, the microphone/studio mixing and
//  the auto-driver. The terminal program and the WebAssembly host include this
//  header. If you add an engine, add it at the end of makeEngines() in
//  section 5 below; do not renumber the existing ones.

#pragma once

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include "car-data.hpp"
#include <memory>
#include <string>
#include <vector>

#if (defined(__SSE2__) || defined(_M_X64)) && !defined(HAS_SSE)
  #include <xmmintrin.h>
  #define HAS_SSE 1
#endif

// =============================================================================
//  1. CONSTANTS AND SMALL HELPERS
// =============================================================================

constexpr double PI   = 3.14159265358979323846;
constexpr int    RATE = 48000;            // output sample rate
constexpr double SR   = RATE * 2.0;       // simulation rate (2x oversampled)
constexpr double DT   = 1.0 / SR;

constexpr double PATM = 101325.0;         // Pa
constexpr double RGAS = 287.0;            // J/(kg K)
constexpr double GAM  = 1.33;             // heat capacity ratio (hot-gas average)

static double clampd(double x, double lo, double hi) { return x < lo ? lo : (x > hi ? hi : x); }
static double smooth01(double x) { x = clampd(x, 0, 1); return x * x * (3 - 2 * x); }
static double lpCoef(double fc, double sr = SR) { return 1.0 - std::exp(-2 * PI * fc / sr); }

// Very small numbers make CPUs crawl; tell the CPU to round them to zero.
[[maybe_unused]] static void flushDenormals() {
#ifdef HAS_SSE
    _mm_setcsr(_mm_getcsr() | 0x8040);
#endif
}

struct Rng {
    uint32_t s = 0x9E3779B9u;
    uint32_t next() { s ^= s << 13; s ^= s >> 17; s ^= s << 5; return s; }
    double uni()   { return next() * (1.0 / 4294967296.0); }       // 0..1
    double bi()    { return uni() * 2.0 - 1.0; }                    // -1..1
    double gauss() { return (uni() + uni() + uni() + uni() - 2.0) * 1.732; }
};

struct OnePole {                                                    // 6 dB/oct low-pass
    double a = 1, z = 0;
    void   set(double fc, double sr = SR) { a = lpCoef(fc, sr); }
    double lp(double x) { z += a * (x - z); return z; }
    double hp(double x) { z += a * (x - z); return x - z; }
};

struct Biquad {
    double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0, z1 = 0, z2 = 0;
    void bandpass(double f, double q, double sr) {
        double w = 2 * PI * f / sr, al = std::sin(w) / (2 * q), a0 = 1 + al;
        b0 = al / a0; b1 = 0; b2 = -b0; a1 = -2 * std::cos(w) / a0; a2 = (1 - al) / a0;
    }
    void lowpass(double f, double q, double sr) {
        double w = 2 * PI * f / sr, al = std::sin(w) / (2 * q), a0 = 1 + al, c = std::cos(w);
        b1 = (1 - c) / a0; b0 = b2 = b1 / 2; a1 = -2 * c / a0; a2 = (1 - al) / a0;
    }
    void lowshelf(double f, double gainDb, double sr) {          // RBJ shelf, gentle slope
        const double A = std::pow(10.0, gainDb / 40.0);
        const double w = 2 * PI * f / sr, al = std::sin(w) * 0.7071, c = std::cos(w), sq = std::sqrt(A);
        const double a0 = (A + 1) + (A - 1) * c + 2 * sq * al;
        b0 = (A * ((A + 1) - (A - 1) * c) + 2 * sq * al) / a0;
        b1 = (2 * A * ((A - 1) - (A + 1) * c)) / a0;
        b2 = (A * ((A + 1) - (A - 1) * c) - 2 * sq * al) / a0;
        a1 = (-2 * ((A - 1) + (A + 1) * c)) / a0;
        a2 = ((A + 1) + (A - 1) * c - 2 * sq * al) / a0;
    }
    void highshelf(double f, double gainDb, double sr) {          // RBJ shelf, gentle slope
        const double A = std::pow(10.0, gainDb / 40.0);
        const double w = 2 * PI * f / sr, al = std::sin(w) * 0.7071, c = std::cos(w), sq = std::sqrt(A);
        const double a0 = (A + 1) - (A - 1) * c + 2 * sq * al;
        b0 = (A * ((A + 1) + (A - 1) * c) + 2 * sq * al) / a0;
        b1 = (-2 * A * ((A - 1) + (A + 1) * c)) / a0;
        b2 = (A * ((A + 1) + (A - 1) * c) - 2 * sq * al) / a0;
        a1 = (2 * ((A - 1) - (A + 1) * c)) / a0;
        a2 = ((A + 1) - (A - 1) * c - 2 * sq * al) / a0;
    }
    double run(double x) {
        double y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        return y;
    }
};

struct Delay {
    std::vector<float> buf;
    size_t mask = 0, w = 0;
    void init(double maxSamples) {
        size_t n = 16;
        while (n < static_cast<size_t>(maxSamples) + 8) n <<= 1;
        buf.assign(n, 0.0f); mask = n - 1; w = 0;
    }
    void write(double x) { buf[w & mask] = static_cast<float>(x); ++w; }
    double read(double d) const {                                   // d >= 1
        size_t i = static_cast<size_t>(d);
        double f = d - static_cast<double>(i);
        return buf[(w - i) & mask] * (1 - f) + buf[(w - i - 1) & mask] * f;
    }
};

// =============================================================================
//  2. PIPES: one-dimensional pressure waves running in both directions
// =============================================================================

struct Pipe {
    Delay fwd, bwd;                 // fwd runs away from the engine, bwd runs back
    OnePole lossF, lossB, lossF2, lossB2;  // wall friction and packing, two poles deep
    double D = 10;                  // travel time in samples
    double S = 1e-3, Z = 1, Y = 1;  // area, impedance, admittance
    double g = 1;                   // broadband loss
    double steep = 0, shF = 0;      // wave steepening (loud peaks travel faster)
    double outF = 0, outB = 0;      // what arrives at the far end / the engine end

    void init(double len, double area, double c, double rho, double lossHz, double gain, double steepness) {
        S = area; Z = rho * c / S; Y = 1 / Z;
        D = std::max(3.0, len / c * SR);
        fwd.init(D * 1.5 + 8); bwd.init(D * 1.5 + 8);
        lossF.set(lossHz); lossB.set(lossHz); lossF2.set(lossHz); lossB2.set(lossHz);
        g = gain; steep = steepness;
    }
    void arrive(double speed) {     // speed: relative speed of sound (hot gas is faster)
        double d = D / speed;
        // Finite-amplitude waves: crests catch up with troughs and form shock fronts.
        double k = clampd(outF * 8.9e-6 * steep, -0.14, 0.14);
        shF += 0.25 * (k - shF);
        outF = lossF2.lp(lossF.lp(fwd.read(std::max(1.0, d * (1 - shF))))) * g;
        outB = lossB2.lp(lossB.lp(bwd.read(std::max(1.0, d)))) * g;
    }
    void send(double inF, double inB) { fwd.write(inF); bwd.write(inB); }
};

// Loud sound bends its own shape: pushes grow, pulls flatten. A quiet engine passes unchanged;
// a hard-worked one gains edge and the growl between its notes.
static inline double bite(double x, double k) { return x + k * x * std::fabs(x) / (1 + std::fabs(x)) * (x > 0 ? 1.0 : 0.25); }

// Gas flow through a valve between a volume (cylinder) and the end of a pipe.
// Solved implicitly, so it stays stable no matter how far the valve is open.
// Returns mass flow out of the volume in kg/s; Upipe is the flow entering the pipe.
static inline double valveFlow(double Pc, double Tc, double V, double Pp, double Tp,
                               double Z, double A, double& Upipe) {
    if (Pp < 0.1 * PATM) Pp = 0.1 * PATM;
    const double d    = Pc - Pp;
    const bool   out  = d >= 0;
    const double Pu   = out ? Pc : Pp, Pd = out ? Pp : Pc, Tu = out ? Tc : Tp;
    const double rho  = Pu / (RGAS * Tu);
    // Volume change on the way through: the gas expands, and takes on the pipe's temperature.
    const double rat  = std::min(6.0, Pu / Pd) * (out ? Tp / Tc : 1.0);
    const double comp = GAM * Pc * DT / V;
    const double Zt   = out ? Z * rat + comp : Z + comp * rat;
    const double k    = 2 * A * A / rho;
    double U = 0.5 * (-k * Zt + std::sqrt(k * k * Zt * Zt + 4 * k * std::fabs(d)));
    U = std::min(U, 0.67 * A * std::sqrt(RGAS * Tu));               // choked at sonic speed
    if (!out) {                                                     // density at the actual port pressure
        Upipe = -U;
        return -U * std::max(0.1 * PATM, Pp - Z * U) / (RGAS * Tp);
    }
    Upipe = U * rat;
    return U * rho;
}

// =============================================================================
//  3. ENGINE DESCRIPTION
// =============================================================================

enum class Kind  { FourStroke, TwoStroke, Rotary };
enum class Blown { None, Turbo, Roots, Centrifugal };
enum class Limit { Spark, Fuel, Soft };
enum class Drive { Rear, Front, All };
enum class Valve { None, BlowOff, Flutter, Recirc };

struct CylSpec  { double fireDeg; int bank; double headerLen; int header; }; // header -1 = its own
struct PipeSpec { double len, dia, lossHz, gain; };                          // metres, metres, Hz, 0..1

enum class Gearbox { Manual, Auto, DCT, Sequential, CVT };   // what kind of transmission the car has
struct CurvePoint { double rpm, torque; };

struct EngineSpec {
    std::string name, blurb, engineCode, firingOrder, induction, exhaustCharacter;
    std::string gearboxCode;
    Kind   kind = Kind::FourStroke;
    bool   diesel = false;
    std::vector<CylSpec> cyl;

    double litres = 2, boreStroke = 1.0, compression = 10.5, rodRatio = 1.7;
    double idle = 850, redline = 6500, inertia = 0.12;
    double breath = 1.0;                         // valve area multiplier
    double evo = 128, evc = 374, ivo = 346, ivc = 588;   // valve timing, deg after firing TDC
    double friction = 1.0;
    double burnVar = 0.03;                       // how much each combustion differs
    double burnDur = 52;
    bool   flap = false;                         // the sound comes from a loose flap, see flapSound()

    double headerDia = 0.042;
    std::vector<PipeSpec> exhaust;               // per bank, collector to tip
    int    crossAfter = -1;                      // X-pipe after this exhaust section
    double crossMix = 0;
    double steep = 1.0;                          // exhaust rasp
    double exNoise = 1.0;                        // turbulence hiss
    double airHz = 11000;                        // distance to the listener dulls the exhaust

    double runnerLen = 0.32, plenum = 3.0;       // metres, litres
    double ductLen = 0.45;

    Blown  blown = Blown::None;
    double boostBar = 0, spool = 1.0, whistle = 1.0;
    Valve  bov = Valve::None;

    double crackle = 0.0;                        // pops on the overrun, 0..1
    double exLevel = 1, inLevel = 0.35, mechLevel = 0.18, gearWhine = 0;
    std::array<double, 3> block{{850, 1900, 3600}};      // structure resonances, Hz

    double mass = 1400, vmax = 260;              // vehicle
    int    gears = 6;
    double spread = 4.2, shiftTime = 0.22;       // first-to-top ratio spread; under 0.1 s = quick-shift
    double grip = 0.9;                           // tyre grip through the driven wheels, in g
    double squeal = 1.0;                         // tyre noise (0 on dirt)
    double pedalTime = 0.20;                     // seconds for the foot to push the gas right down
    bool   propeller = false;                    // propeller load instead of a car
    double propGear = 1.0; int propBlades = 3; double propLevel = 0.5;

    Limit  limitStyle = Limit::Spark;            // spark cut, fuel cut, or soft retard
    Drive  drive = Drive::Rear;                  // driven axle(s): load transfer helps or hurts it
    double vvt = 0;                              // cam-phaser advance available, degrees
    double vtecAt = 0;                           // two-stage cam crossover rpm (0 = fixed cam)
    bool   deact = false;                        // cylinder deactivation at light cruise
    bool   converter = false;                    // torque converter instead of a friction clutch
    Gearbox gearbox = Gearbox::Manual;           // transmission type (drives quick shifts and UI defaults)
    bool   launchCtl = false; double launchAt = 0.42;   // fraction of idle..redline held on launch
    double antilag = 0;                          // 0..1, off-throttle boost held by late burning
    bool   jake = false;                         // compression-release (Jake) engine brake
    std::vector<double> ratios;                  // optional real gear ratios, 1st..top
    std::vector<double> finalRatios;             // optional final drive per gear (e.g. LDF)
    std::vector<CurvePoint> torqueCurve;         // rpm and Nm, ascending; optional
    double finalDrive = 0, tire = 0, transfer = 1; // final drive, rolling circumference m, transfer ratio
    bool transferIncluded = false;               // final drive already includes the transfer (split AWD axles)
    double bore = 0, stroke = 0, powerHp = 0, powerRpm = 0, torqueNm = 0, torqueRpm = 0, torqueScale = 1;
    double limiterHold = 0.012, limiterDrop = 0.022, limiterHz = 0, limiterDuty = 0.70, limiterRpm = 0;
    double converterStall = 0, converterLock = 0.86, clutchBite = 0.34, launchTarget = 0;
    double rattle = 0, drone = 0, shiftUp = 0.975, shiftDown = 0.65, shiftCooldown = 0.35;
    bool physical = false, modern = false;
    double work = 1;                             // trims the simulated power to the published figure
    double cdA = 0;                              // optional drag area, m^2 (0 = derived from vmax)
};

[[maybe_unused]] static const char* gearboxName(const EngineSpec& s) {
    static thread_local char buf[64];
    if (s.propeller) return "aircraft propeller";
    const char* kind = s.gearbox == Gearbox::Auto ? "automatic" : s.gearbox == Gearbox::DCT ? "DCT"
                     : s.gearbox == Gearbox::Sequential ? "sequential" : s.gearbox == Gearbox::CVT ? "CVT" : "manual";
    std::snprintf(buf, sizeof buf, "%d-speed %s", s.gears, kind);
    return buf;
}

// =============================================================================
//  4. THE ENGINE SIMULATION
// =============================================================================

struct Telemetry {
    double rpm = 0, throttle = 0, pedal = 0, brake = 0, clutch = 1, map = 1, boost = 0, kmh = 0, kw = 0, nm = 0, slip = 0, g = 0;
    int  gear = 0;
    bool running = false, limiter = false, shifting = false, clutchSlip = false, traction = false, launch = false;
    bool automatic = false, tcOn = true;
    bool crackle = true, cut = false;
    double limiterTarget = 0, cutRate = 0, converterSlip = 0, shiftProgress = 0;
    int cutCount = 0;
    bool valve = true;
    bool deact = false, jake = false, vtec = false;
    double camDeg = 0;
};

class Engine {
public:
    EngineSpec spec;
    struct TuneState {
        double bore = 0, stroke = 0, compression = 0, cam = 0, idle = 0, redline = 0, lope = 0, flywheel = 1, throttle = 1, revHang = 0;
        double boost = 0, turboSize = 1, pulley = 1, intercooler = 1, als = 0, two = 0, launchBoost = 0, nitrous = 0;
        double afr = 0, timing = 0, fuel = 0, limiter = 0, crackle = 0, exhaust = 1, intake = 1, tire = 0, grip = 1, mass = 1, distribution = 0.5, drag = 1, suspension = 1, squat = 1, wheelspin = 1;
        double final = 0, shift = 0, clutch = 0, stall = 0, launch = 0, autoUp = 0, autoDown = 0, mic = 0, reverb = 0.65, rival = 1.5;
        std::array<double, 12> ratios{};
    } tune;
    struct WebState {
        double launchRpm = 3500, rollRpm = 3500, curve = 0, revHang = 0, heat = 0, pressure = 1;
        double load = 0, lift = 0, weight = 0, wheelie = 0, smoke = 0, grip = 1, sideways = 0;
        double spray = 0, purge = 0, flame = 0, rolling = 0, boost = 0, lastPedal = 0, rollSpeed = 0;
        int mode = 0, two = 0, als = 0, rollAls = 0, brakeBoost = 0, transbrake = 0, gearBoost = 0;
        int nosArm = 0, nosSpray = 0, nosPurge = 0, surface = 0, tire = 0, chute = 0, window = 0, burnout = 0, corner = 0, misfire = 0, budget = 3;
        int missed = 0, lash = 0;
    } web;

    explicit Engine(const EngineSpec& s, bool calibrate = true) : spec(s) {
        build();
        if (calibrate) calibrateLevels();
    }

    // ---- controls ------------------------------------------------------------
    // The pedals are targets: a foot needs a moment to travel, see pedals().
    void setThrottle(double t) { gasTarget = clampd(t, 0, 1); }
    void setBrake(double b)    { brakeTarget = clampd(b, 0, 1); }
    void setClutch(double c)   { clutchTarget = clampd(c, 0, 1); }              // 1 = pedal pushed down
    void setAutomatic(bool on) { automatic = on && !spec.propeller; }
    void setTraction(bool on)  { tcOn = on; }
    void setCrackle(bool on) { crackleOn = on; }   // exhaust pops and bangs on/off
    void setValveMode(int m) { valveMode = (m < 0 || m > 2) ? 1 : m; }   // exhaust valve: 0 shut, 1 open, 2 automatic
    int  valveModeNow() const { return valveMode; }
    bool valveOpenNow() const { return valveMode == 1 || (valveMode == 2 && valveAutoOpen); }
    void setDragScale(double s) { dragScale = clampd(s, 0.3, 1.5); }   // slipstreaming: the car ahead punches a hole in the air
    void setFar(bool on) {     // too far away to hear the small sounds: skip them and look the piston up in a table
        if (on == far) return;
        far = false; if (on && volumes.empty()) volumes.resize(1024);
        if (on) for (int i = 0; i < 1024; ++i) volumes[i] = volume(i * 360.0 / 1024);
        far = on;
    }
    void setLine(bool on)      { lineHeld = on; }               // transbrake: the car stays put whatever the engine does
    void toggleIgnition()      { if (ignition) ignition = false; else start(); }
    void setCold(double c)     { cold = coldNow = clampd(c, 0, 1); }
    void coldStart()           { neutral(); ignition = false; starter = 0; coolT = 0.4; }  // stops first, then restarts cold
    void start()               { ignition = true; starter = 5.0; catchT = (0.45 + 0.5 * rng.uni()) * (0.5 + 0.5 * cold); flarePending = true; startFlare = 0; coolT = 0; }
    void warmStart()           { ignition = true; catchT = 0; flarePending = false; startFlare = 0; omega = spec.idle * 2 * PI / 60; }

    enum class Shift { Ok, AtEnd, TooFast };
    Shift shift(int dir) {
        if (spec.propeller) return Shift::AtEnd;
        const int from = shifting ? shiftTo : gear;
        int to = std::max(0, std::min(spec.gears, from + dir));
        if (to == from) return Shift::AtEnd;
        // From neutral while rolling, pick the gear that suits the speed.
        if (from == 0) while (to < spec.gears && gearRpm(to) > spec.redline * 0.85) ++to;
        if (dir < 0 && to > 0 && gearRpm(to) > spec.redline * 1.02) return Shift::TooFast;   // would over-rev
        if (shifting && swapped) { queued = dir; return Shift::Ok; }                       // finish this one first
        if (shifting) { shiftTo = to; return Shift::Ok; }
        beginShift(to);
        return Shift::Ok;
    }
    Shift userShift(int dir) { userHold = 2.5; return shift(dir); }     // the automatic leaves the driver's choice alone for a bit
    void neutral() { if (gear || shifting) { queued = 0; beginShift(0); } }
    double gearRpm(int g) const { return wheel * drivetrain(g) * 60 / (2 * PI); }  // wheel m/s to crank rpm

    Telemetry telemetry() const {
        Telemetry t;
        t.rpm = rpm(); t.throttle = thr; t.pedal = pedal; t.brake = brake; t.clutch = 1 - clutchPedal;
        t.map = pPlenum / PATM; t.boost = boost / 1e5;
        t.kmh = vel * 3.6; t.nm = showT; t.kw = std::max(0.0, showT * omega / 1000);
        t.gear = shifting && swapped ? shiftTo : gear;
        t.running = ignition && rpm() > spec.idle * 0.5; t.limiter = limiting; t.cut = limiting || cutSpark;
        t.limiterTarget = limiterTarget; t.cutRate = cutRate; t.cutCount = cutCount; t.converterSlip = converterSlip;
        t.shiftProgress = shifting ? shiftT / std::max(0.001, spec.shiftTime) : 0;
        t.shifting = shifting; t.clutchSlip = !spec.converter && gear > 0 && !shifting && !locked && pedal > 0.03 && ignition;
        t.slip = slip; t.g = accel / 9.81; t.traction = tcCut > 0.08; t.launch = launchHold; t.automatic = automatic; t.tcOn = tcOn; t.crackle = crackleOn;
        t.deact = deactOn; t.jake = jakeOn; t.vtec = vtecState > 0.5; t.camDeg = vvtNow; t.valve = valveOpenNow();
        return t;
    }
    double rpm() const { return omega * 60 / (2 * PI); }
    double firingPhase() const { return thetaDeg / cycle; }
    int firingEvents() const { return firings; }
    double crankCycle() const { return cycle; }
    void webBudget(int v) { web.budget = static_cast<int>(clampd(v, 0, 3)); }
    void tuneSet(int k, double v) {
        if (k >= 100 && k < 112) { if (k - 100 < spec.gears) { v = clampd(v, 0.25, 8); tune.ratios[k - 100] = v; if (static_cast<int>(spec.ratios.size()) == spec.gears) spec.ratios[k - 100] = v; } return; }
        switch (k) {
            case 0: tune.bore = clampd(v, 0, 150); if (tune.bore > 0) spec.bore = tune.bore; break;
            case 1: tune.stroke = clampd(v, 0, 150); if (tune.stroke > 0) spec.stroke = tune.stroke; break;
            case 2: tune.compression = clampd(v, 6, 18); spec.compression = tune.compression; break;
            case 3: tune.cam = clampd(v, 0, 40); break; case 4: tune.idle = clampd(v, 350, 1800); spec.idle = tune.idle; break;
            case 5: tune.redline = clampd(v, 2000, 12500); spec.redline = tune.redline; if (spec.limiterRpm > 0) spec.limiterRpm = std::min(spec.limiterRpm, tune.redline); break;
            case 6: tune.lope = clampd(v, 0, 1); break; case 7: tune.flywheel = clampd(v, 0.4, 2.5); spec.inertia = std::max(0.05, baseTuneInertia * tune.flywheel); break;
            case 8: tune.throttle = clampd(v, 0.2, 2.5); break; case 9: tune.revHang = clampd(v, 0, 1); web.revHang = tune.revHang; break;
            case 10: tune.boost = clampd(v, 0, 4); if (tune.boost > 0 && spec.blown == Blown::None) spec.blown = Blown::Turbo; if (tune.boost == 0 && baseTuneBlown == Blown::None) spec.blown = Blown::None; spec.boostBar = tune.boost; break;
            case 11: tune.turboSize = clampd(v, 0.5, 2.5); break; case 12: tune.pulley = clampd(v, 0.5, 2.0); break;
            case 13: tune.intercooler = clampd(v, 0.5, 1.5); break; case 14: tune.als = clampd(v, 0, 1); spec.antilag = tune.als; break;
            case 15: tune.two = clampd(v, 0, 9000); spec.launchTarget = tune.two; spec.launchCtl = tune.two > 0 || (tune.two == 0 && baseTuneLaunchCtl); break;
            case 16: tune.launchBoost = clampd(v, 0, 4); break; case 17: tune.nitrous = clampd(v, 0, 0.75); break;
            case 18: tune.afr = clampd(v, 9, 18); break; case 19: tune.timing = clampd(v, -15, 30); break; case 20: tune.fuel = clampd(v, 0, 3); break;
            case 21: tune.limiter = clampd(v, 0, 12500); if (tune.limiter > 0) spec.limiterRpm = std::min(spec.redline, tune.limiter); break;
            case 22: tune.crackle = clampd(v, 0, 1); spec.crackle = tune.crackle; break;
            case 23: tune.exhaust = clampd(v, 0.25, 2); spec.exLevel = baseTuneEx * tune.exhaust; break;
            case 24: tune.intake = clampd(v, 0.25, 2); spec.inLevel = baseTuneIn * tune.intake; break;
            case 25: tune.tire = clampd(v, 0, 3); if (tune.tire > 0) spec.tire = tune.tire; break; case 26: tune.grip = clampd(v, 0.3, 2.0); spec.grip = baseTuneGrip * tune.grip; break;
            case 27: tune.mass = clampd(v, 0.5, 2); spec.mass = baseTuneMass * tune.mass; break; case 28: tune.distribution = clampd(v, 0.25, 0.75); break;
            case 29: tune.drag = clampd(v, 0.35, 2); break; case 30: tune.suspension = clampd(v, 0.3, 2); break; case 31: tune.squat = clampd(v, 0, 2); break; case 32: tune.wheelspin = clampd(v, 0, 2); break;
            case 33: tune.final = clampd(v, 0, 8); spec.finalDrive = tune.final > 0 ? tune.final : baseTuneFinal; if (tune.final <= 0 || std::fabs(tune.final - baseTuneFinal) < 0.001) spec.finalRatios = baseTuneFinalRatios; else spec.finalRatios.clear(); break;
            case 34: tune.shift = clampd(v, 0.04, 1.5); spec.shiftTime = tune.shift; break; case 35: tune.clutch = clampd(v, 0.05, 0.95); spec.clutchBite = tune.clutch; break;
            case 36: tune.stall = clampd(v, 0, 6500); spec.converterStall = tune.stall; break; case 37: tune.launch = clampd(v, 0, 1); spec.launchAt = tune.launch; break;
            case 38: tune.autoUp = clampd(v, 0.45, 0.99); spec.shiftUp = tune.autoUp; break; case 39: tune.autoDown = clampd(v, 0.20, 0.85); spec.shiftDown = tune.autoDown; break;
            case 40: tune.mic = clampd(v, 0, 2); break; case 41: tune.reverb = clampd(v, 0, 1); break; case 42: tune.rival = clampd(v, 0, 2); break;
            default: return;
        }
        if (k == 0 || k == 1) {
            if (spec.bore > 0 && spec.stroke > 0) { spec.boreStroke = spec.bore / spec.stroke; if (baseTuneBore > 0 && baseTuneStroke > 0 && baseTuneLitres > 0) spec.litres = baseTuneLitres * (spec.bore / baseTuneBore) * (spec.bore / baseTuneBore) * (spec.stroke / baseTuneStroke); }
            if (spec.bore > 0 && spec.stroke > 0) { const int n = std::max(1, static_cast<int>(cyls.size())), breathers = spec.kind == Kind::Rotary ? std::max(1, n / 3) : n; Vd = spec.litres * 1e-3 / (spec.kind == Kind::Rotary ? n / 3.0 : n); Vc = Vd / std::max(2.0, spec.compression - 1); crankR = spec.stroke * 0.0005; rodL = crankR * 2 * spec.rodRatio; pistonA = PI * spec.bore * spec.bore * 0.25e-6; Aex = 0.120 * pistonA * spec.breath; Ain = 0.155 * pistonA * spec.breath; Athr = 0.085 * pistonA * breathers * spec.breath * std::pow(std::max(1.0, 4.0 / breathers), 0.7); if (spec.kind == Kind::TwoStroke) Athr *= 1.4; for (auto& c : cyls) { double a = thetaDeg - c.s.fireDeg; if (a < 0) a += cycle; c.V = volume(a * norm); } }
        }
        if (k == 2) Vc = Vd / std::max(2.0, spec.compression - 1);
        if (k == 5) exFlowRef = spec.litres * 1e-3 * (spec.kind == Kind::Rotary ? 2 : 1) * (spec.kind == Kind::TwoStroke ? 2 : 1) * 1.1 * spec.redline / 120 * 0.42;
        if (k == 0 || k == 1 || k == 2 || k == 3 || k == 10 || k == 11 || k == 12 || k == 13 || k == 17 || k == 18 || k == 19 || k == 20) {
            double scale = baseTuneScale * (1 + (spec.boostBar - baseTuneBoost) * 0.22 / (1 + baseTuneBoost));
            if (baseTuneLitres > 0) scale *= std::pow(spec.litres / baseTuneLitres, 0.7);
            scale *= 1 + (tune.cam / 40) * 0.04 + (tune.pulley - 1) * 0.10 + (tune.intercooler - 1) * 0.08 + tune.nitrous * 0.45;
            if (tune.afr > 0) scale *= 1 - std::fabs(tune.afr - 13.1) * 0.012;
            scale *= 1 + tune.timing * 0.003 + tune.fuel * 0.015;
            spec.torqueScale = clampd(scale, 0.50, 2.50);
            if (spec.physical && spec.torqueNm > 0) peakTorque = spec.torqueNm * spec.torqueScale;
        }
    }
    double tuneGet(int k) const {
        if (k >= 100 && k < 112) return k - 100 < spec.gears && static_cast<int>(spec.ratios.size()) == spec.gears ? spec.ratios[k - 100] : 0;
        switch (k) {
            case 0: return spec.bore; case 1: return spec.stroke; case 2: return spec.compression; case 3: return tune.cam; case 4: return spec.idle; case 5: return spec.redline; case 6: return tune.lope; case 7: return tune.flywheel;
            case 8: return tune.throttle; case 9: return tune.revHang; case 10: return spec.boostBar; case 11: return tune.turboSize; case 12: return tune.pulley; case 13: return tune.intercooler; case 14: return tune.als; case 15: return tune.two; case 16: return tune.launchBoost; case 17: return tune.nitrous;
            case 18: return tune.afr; case 19: return tune.timing; case 20: return tune.fuel; case 21: return spec.limiterRpm > 0 ? spec.limiterRpm : spec.redline; case 22: return spec.crackle; case 23: return tune.exhaust; case 24: return tune.intake;
            case 25: return spec.tire; case 26: return tune.grip; case 27: return tune.mass; case 28: return tune.distribution; case 29: return tune.drag; case 30: return tune.suspension; case 31: return tune.squat; case 32: return tune.wheelspin;
            case 33: return spec.finalDrive; case 34: return spec.shiftTime; case 35: return spec.clutchBite; case 36: return spec.converterStall; case 37: return spec.launchAt; case 38: return spec.shiftUp; case 39: return spec.shiftDown; case 40: return tune.mic; case 41: return tune.reverb; case 42: return tune.rival;
            default: return 0;
        }
    }
    void webSet(int k, double v) {
        switch (k) {
            case 0: web.mode = v > 0; break; case 1: web.two = v > 0; break;
            case 2: web.launchRpm = clampd(v, 1200, spec.redline * 0.98); break;
            case 3: web.als = v > 0; break; case 4: web.rollAls = v > 0; break;
            case 5: web.rollRpm = clampd(v, 1200, spec.redline * 0.98); break;
            case 6: web.brakeBoost = v > 0; break; case 7: web.transbrake = v > 0; break;
            case 8: web.gearBoost = v > 0; break; case 9: web.nosArm = v > 0; break;
            case 10: web.nosSpray = v > 0; break; case 11: web.nosPurge = v > 0; break;
            case 12: web.surface = static_cast<int>(clampd(v, 0, 4)); break;
            case 13: web.tire = static_cast<int>(clampd(v, 0, 2)); break;
            case 14: web.chute = v > 0; break; case 15: web.window = v > 0; break;
            case 16: web.curve = clampd(v, -0.65, 0.65); break; case 17: web.revHang = clampd(v, 0, 1); break;
            case 18: if (v > 0) web.pressure = 1; break; case 19: web.burnout = v > 0; break; case 20: web.corner = v > 0; break;
            case 21: web.misfire = v > 0; break;
        }
    }
    double webGet(int k) const {
        switch (k) {
            case 0: return web.mode; case 1: return launchHold; case 2: return limiting; case 3: return web.heat;
            case 4: return web.grip; case 5: return web.smoke; case 6: return web.wheelie; case 7: return web.weight;
            case 8: return web.sideways; case 9: return web.pressure; case 10: return web.spray; case 11: return web.purge;
            case 12: return web.flame; case 13: return web.rolling; case 14: return web.load; case 15: return web.lift;
            case 16: return starter > 0 ? 1 : 0; case 17: return startFlare; case 18: return deactOn;
            case 19: return web.boost; case 20: return lagOn; case 21: return slip; case 22: return web.window;
            case 23: return web.surface; case 24: return web.tire; case 25: return web.burnout; case 26: return web.corner;
            case 27: return web.misfire; case 28: return web.missed; case 29: return web.lash; case 30: return spec.gearWhine;
            case 31: return static_cast<int>(spec.limitStyle); case 32: return web.curve; case 33: return web.revHang; case 34: return spec.inertia;
            case 35: return spec.deact; case 36: return spec.burnVar; case 37: return limiterTarget; case 38: return cutCount;
            case 39: return cutRate; case 40: return converterSlip; case 41: return spec.rattle; case 42: return spec.drone;
            case 43: return spec.physical ? spec.clutchBite : 0.34; case 44: return spec.physical ? spec.converterStall : 0;
            case 45: return spec.converter && locked; case 46: return shifting ? shiftT / std::max(0.001, spec.shiftTime) : 0; case 47: return turboPitch;
        }
        return 0;
    }

    double road = 0;             // tyres and wind, a fifth microphone signal written by step()
    double layerBlower = 0;      // separately available to the web mixer; still included in intake

    // One simulation step. Fills the exhaust (stereo), intake and mechanical signals.
    void step(double& exL, double& exR, double& in, double& mech) {
        if (far ? detail > 0 : detail < 1) detail = clampd(detail + (far ? -DT : DT) * 5, 0, 1);
        pedals();
        gearbox();
        controls();
        const double dTheta = omega * DT;                               // crank radians this step
        thetaDeg += dTheta * (180 / PI);
        if (thetaDeg >= cycle) thetaDeg -= cycle;

        const double gasSpeed = 0.86 + 0.18 * heat;
        for (auto& h : headers) { h.pipe.arrive(gasSpeed); h.U = 0; }
        for (auto& b : banks) for (auto& p : b.pipes) p.arrive(gasSpeed);

        double torque = 0, knock = 0, runnerFlow = 0;
        for (auto& c : cyls) {
            if (spec.kind == Kind::TwoStroke) stepTwoStroke(c, dTheta, torque, knock, runnerFlow);
            else                              stepFourStroke(c, dTheta, torque, knock, runnerFlow);
        }

        stepIntake(runnerFlow, in);
        stepExhaust(exL, exR);
        if (spec.flap) exL = exR = flapSound();
        if (!valveOpenNow() && !spec.propeller && !spec.flap) {   // exhaust valve shut: an extra muffler chamber at the tips
            exL = valveLpL.lp(exL) * 0.62;
            exR = valveLpR.lp(exR) * 0.62;
        }
        stepCrank(torque);
        stepMechanical(knock, mech);
        road = detail > 0 ? roadSound() * detail : 0;

        exL *= gEx; exR *= gEx;
        if (!muteExtras && !spec.flap) {
            // Lugging booms, revving screams: small tips radiate the high notes better than the low ones.
            const double n = clampd(rpm() / spec.redline, 0, 1.05);
            const double swell = 1 + thr * (0.66 * n - 0.48) - (1 - thr) * std::max(idleHush, 0.38 * smooth01((n - 0.18) / 0.4)), k = 0.9 * spec.steep;
            exL = ::bite(exL * swell, k); exR = ::bite(exR * swell, k);
            // Thin steel rings when the pulses hit it: the rasp of a hard-worked exhaust.
            const double hit = steel * thr * thr * n * detail;
            if (detail > 0) exL += hit * (wallL[0].run(exL) + 0.7 * wallL[1].run(exL)), exR += hit * (wallR[0].run(exR) + 0.7 * wallR[1].run(exR));
        }
        exL *= spec.exLevel; exR *= spec.exLevel;
        layerBlower = blowerSound();
        in = in * gIn * spec.inLevel + layerBlower;
        if (spec.propeller) { double p = propSound(); exL += p; exR += p; }
        if (web.mode) {
            const double drop = std::max(0.0, web.lastPedal - pedal);
            web.load += (pedal * (0.65 + 0.35 * clampd(boost / std::max(spec.boostBar * 1e5, 1.0), 0, 1)) - web.load) * DT * (pedal > web.load ? 2.0 : 0.55);
            web.lift = std::max(web.lift * (1 - DT * 1.8), drop > 0.00005 ? std::min(1.0, drop * 5000) * web.load : 0);
            web.lastPedal = pedal;
            web.flame = std::max(0.0, web.flame - DT * 4.0);
            if (launchHold && limiting && crackleOn && !spec.diesel && rng.uni() < DT * 18) web.flame = 0.6 + 0.4 * rng.uni();
            web.spray = web.nosArm && web.nosSpray && ignition && pedal > 0.3 && rpm() > spec.idle * 1.3 && web.pressure > 0.02 ? 1 : 0;
            web.purge = web.nosArm && web.nosPurge && web.pressure > 0.02 ? 1 : 0;
            if (web.spray) web.pressure = std::max(0.0, web.pressure - DT / 12.0);
            if (web.purge) web.pressure = std::max(0.0, web.pressure - DT / 9.0);
        }
    }

private:
    struct Cylinder {
        CylSpec s{};
        int header = 0;
        double V = 0, P = PATM, T = 400, m = 0, mf = 0;   // volume, pressure, temp, mass, fresh mass
        double back = 0;                                   // burnt gas pushed back into the intake
        double Q = 0, xb = 0, burnStart = 0, burnDur = 50; // heat release
        bool   armed = true, burning = false, firing = false;
        double Ux = 0;                                     // last exhaust flow
        double trim = 1;                                   // each cylinder is a little different
        double drift = 0;                                  // and wanders over a few cycles
        int    idx = 0; bool dead = false;                   // firing index; dead = deactivated
        double Pcc = PATM;                                 // crankcase pressure (two-stroke)
        double lastPh = 0;
        Pipe   runner;
    };
    struct Header { Pipe pipe; int bank = 0; double U = 0, Ulast = 0; };
    struct Bank {
        std::vector<Pipe> pipes;
        std::vector<int>  heads;
        OnePole tip, air, nL1, nL2, nR1, nR2, aL, aR;
        double fuel = 0, popEnv = 0, popTail = 0, popAmp = 0, popRise = 0, popTau = 0.002, panL = 0.7, panR = 0.7;
        double burEnv = 0, burAmp = 0, burTau = 0.006;
        double popAt = 0, popGain = 1;                     // a bang on its way: seconds left, strength
        double pj = 0, fIn = 0, jet = 0;
    };

    std::vector<Cylinder> cyls;
    std::vector<Header>   headers;
    std::vector<Bank>     banks;
    Pipe duct;
    OnePole ductTip, inNoise;
    Rng rng;

    double cycle = 720, norm = 1;             // shaft degrees per cycle; scale to 4-stroke degrees
    double baseTuneBore = 0, baseTuneStroke = 0, baseTuneLitres = 0, baseTuneInertia = 0, baseTuneGrip = 0, baseTuneMass = 0, baseTuneEx = 0, baseTuneIn = 0, baseTuneBoost = 0, baseTuneScale = 1, baseTuneFinal = 0;
    std::vector<double> baseTuneFinalRatios; bool baseTuneLaunchCtl = false;
    Blown baseTuneBlown = Blown::None;
    double Vd = 0, Vc = 0, crankR = 0, rodL = 0, pistonA = 0;
    double Aex = 0, Ain = 0, Athr = 0, Vpl = 0;

    double omega = 0, thetaDeg = 0; int firings = 0;
    double pedal = 0, thr = 0, thrLP = 0, idleTrim = 0.02, idleAir = 0, idleSpark = 1, rateLP = 0, lastRpm = 0, brake = 0, rpmFast = 0;
    double gasTarget = 0, brakeTarget = 0, clutchTarget = 0, clutchPedal = 0, want = 0, alpha = 0, lastOmega = 0;
    double pPlenum = PATM, boost = 0, turbo = 0, exFlow = 0, exFlowRef = 1, throttleFlow = 0;
    double heat = 0.4, torqueLP = 0, peakTorque = 100;
    bool   ignition = false;
    double catchT = 0, starter = 0, fuelCut = 0, limitHold = 0, limitRelease = 0;
    double limiterTarget = 0, cutRate = 0, converterSlip = 0; int cutCount = 0;
    double startFlare = 0; bool flarePending = false;   // revs jump when the engine catches, then settle
    bool   limiting = false, overrun = false, cutSpark = false;
    bool   fuelLimiting = false, deactOn = false, jakeOn = false, lagOn = false, vtecOn = false;
    double lagLeft = 0, detail = 1;                      // detail: 0 = only what carries over a distance
    bool   far = false; std::vector<double> volumes;
    double cold = 1, coldNow = 1, coolT = 0, softCut = 0, vvtNow = 0, vtecState = 0, deactT = 0, rootsBoost = 0, convMult = 1;
    bool   holdRpm = false;
    // gearbox and clutch
    int    gear = 0, shiftFrom = 0, shiftTo = 0, queued = 0;
    bool   shifting = false, swapped = false, quick = false, locked = false, automatic = false, launchHold = false, crackleOn = true;
    int    valveMode = 1; bool valveAutoOpen = true;   // 0 shut, 1 open, 2 automatic (opens with throttle and revs)
    bool   powerShift = false;                          // automatic upshift: one clutch hands over to the next, foot stays down
    double creepLoad = 0, shiftCap = 0, shiftEase = 0;                 // what the oncoming clutch carries; torque the engine gives up meanwhile
    double shiftT = 0, bite = 1, twist = 0, shaftT = 0, autoWait = 0, userHold = 0, matchedT = 0, prevShaftT = 0, lashT = 0, cvtRatio = 0;
    // car
    double vel = 0, accel = 0, wheel = 0, slip = 0, tyreF = 0, gTop = 1, tcCut = 0, tcHeld = 0, showT = 0, dragScale = 1;
    bool   tcOn = true, lineHeld = false;
    double idleHush = 0;                                // small engines share one pipe and idle too loud beside their full voice
    double bovPhase = 0, bovT = 0, bovAmp = 0, lastThr = 0;
    double phTurbo = 0, phBlower = 0, phGear = 0, phStart = 0, phProp = 0;
    double turboEach = 1, turboBig = 1, turboPitch = 1, turboAir = 1, turboTune = -1, chopRate = 1, chopAmp = 1, phShaft = 0, phFinal = 0, gearLoad = 0;
    Biquad surge;
    OnePole bovLp, bovHp, propLp, propHp, whLp, roadLp, windLp, windHp, scrubLp, valveLpL, valveLpR;
    Biquad sq1, sq2, wallL[2], wallR[2];               // squeal; the ring of the exhaust's walls
    double steel = 0;
    double sqEnv = 0, sqWander = 0, clunk = 0;
    int    sqTick = 0;
    double wob = 0;

    // loose flap
    double push = 0, gut = 0, tank = 1, flapX = -1, flapV = 0, flowWas = 0, leak = 0, grip = 1;
    OnePole sway, soft, wet;
    Biquad cheeks;

    Biquad res[3];
    double tick = 0; OnePole tickLp, knockHp, mechLp;

    double gEx = 1, gIn = 1, gMech = 1;

    // ---- construction --------------------------------------------------------
    void build() {
        baseTuneBore = spec.bore; baseTuneStroke = spec.stroke; baseTuneLitres = spec.litres; baseTuneInertia = spec.inertia; baseTuneGrip = spec.grip; baseTuneMass = spec.mass; baseTuneEx = spec.exLevel; baseTuneIn = spec.inLevel; baseTuneBoost = spec.boostBar; baseTuneScale = spec.torqueScale; baseTuneBlown = spec.blown; baseTuneFinal = spec.finalDrive; baseTuneFinalRatios = spec.finalRatios; baseTuneLaunchCtl = spec.launchCtl;
        tune.als = spec.antilag; tune.two = spec.launchTarget; tune.afr = 13.1;
        const int n = static_cast<int>(spec.cyl.size());
        cycle = spec.kind == Kind::Rotary ? 1080 : (spec.kind == Kind::TwoStroke ? 360 : 720);
        norm  = spec.kind == Kind::Rotary ? 720.0 / 1080.0 : 1.0;
        Vd = spec.litres * 1e-3 / n;
        if (spec.kind == Kind::Rotary) Vd = spec.litres * 1e-3 / (n / 3.0);     // three faces per rotor
        Vc = Vd / (spec.compression - 1);
        const double bore = std::cbrt(4 * Vd * spec.boreStroke / PI);
        pistonA = PI * bore * bore / 4;
        crankR = Vd / pistonA / 2;
        rodL = crankR * 2 * spec.rodRatio;
        Aex = 0.120 * pistonA * spec.breath;
        Ain = 0.155 * pistonA * spec.breath;
        const int breathers = spec.kind == Kind::Rotary ? n / 3 : n;
        // Few cylinders share a throttle poorly (their intake strokes do not overlap), so it must be larger.
        Athr = 0.085 * pistonA * breathers * spec.breath * std::pow(std::max(1.0, 4.0 / breathers), 0.7);
        if (spec.kind == Kind::TwoStroke) Athr *= 1.4;
        Vpl = spec.plenum * 1e-3;

        const double cEx = 575, rhoEx = 0.40, cIn = 345, rhoIn = 1.19;

        int nb = 0;
        for (auto& c : spec.cyl) nb = std::max(nb, c.bank + 1);
        banks.resize(nb);
        const double Sh = PI * spec.headerDia * spec.headerDia / 4;

        cyls.resize(n);
        for (int i = 0; i < n; ++i) {
            Cylinder& c = cyls[i];
            c.s = spec.cyl[i]; c.idx = i;
            c.trim = 1 + 0.012 * rng.bi();
            c.V = volume(0); c.m = PATM * c.V / (RGAS * 400);
            const double Sr = 0.28 * pistonA * spec.breath;
            c.runner.init(spec.runnerLen * (1 + 0.008 * rng.bi()), Sr, cIn, rhoIn, 6500, 1.0, 0);   // no broadband loss: it would act as an air leak
            int h = c.s.header;
            if (h < 0) h = static_cast<int>(headers.size());
            if (h >= static_cast<int>(headers.size())) {
                headers.resize(h + 1);
                headers[h].bank = c.s.bank;
                headers[h].pipe.init(c.s.headerLen * (1 + 0.004 * rng.bi()), Sh, cEx * 1.06, rhoEx, 14000, 0.985, spec.steep);
                banks[c.s.bank].heads.push_back(h);
            }
            c.header = h;
        }
        for (int b = 0; b < nb; ++b) {
            Bank& bk = banks[b];
            for (auto& p : spec.exhaust) {
                bk.pipes.emplace_back();
                // small left/right length differences keep the two tips from sounding cloned
                bk.pipes.back().init(p.len * (1 + 0.035 * b / std::max(1, nb)), PI * p.dia * p.dia / 4,
                                     cEx * 0.95, rhoEx, p.lossHz, p.gain, spec.steep);
            }
            const double rTip = spec.exhaust.back().dia / 2;
            bk.tip.set(clampd(0.18 * cEx / rTip, 800, 9000));
            bk.nL1.set(9000); bk.nL2.set(260); bk.nR1.set(9000); bk.nR2.set(260); bk.aL.set(spec.airHz); bk.aR.set(spec.airHz); bk.air.set(spec.airHz);   // turbulence hiss spans the jet-noise band, not just the midrange
            const double pan = nb == 1 ? 0 : (2.0 * b / (nb - 1) - 1) * 0.55;
            bk.panL = std::cos((pan + 1) * PI / 4); bk.panR = std::sin((pan + 1) * PI / 4);
        }

        duct.init(spec.ductLen, Athr * 1.7, cIn, rhoIn, 7000, 0.97, 0);
        ductTip.set(clampd(0.18 * cIn / std::sqrt(Athr * 1.7 / PI), 500, 6000));
        inNoise.set(3500);

        for (int i = 0; i < 3; ++i) res[i].bandpass(spec.block[i], i == 0 ? 2.2 : 3.0, SR);
        tickLp.set(5500); knockHp.set(700); mechLp.set(9000);
        kOpen = lpCoef(25); kClose = lpCoef(spec.shiftTime < 0.1 ? 18 : 11);
        bovLp.set(5200); bovHp.set(900); propLp.set(700); propHp.set(60); whLp.set(9000);
        valveLpL.set(1100); valveLpR.set(1100);   // shut valve: bright exhaust turned to a cruise murmur
        roadLp.set(260); windLp.set(900); windHp.set(250); scrubLp.set(2600);
        sway.set(2.5); soft.set(2600); wet.set(3500); cheeks.bandpass(250, 1.1, SR);
        const double own = std::fmod(spec.litres * 7.31 + n * 0.37, 1.0);                      // every system rings at its own notes
        wallL[0].bandpass(1450 + 700 * own, 7, SR); wallR[0].bandpass(1510 + 700 * own, 7, SR);
        wallL[1].bandpass(2700 + 900 * own, 9, SR); wallR[1].bandpass(2830 + 900 * own, 9, SR);
        steel = spec.diesel ? 1.2 : 2.8 * clampd(1.7 - 0.7 * spec.steep, 0.3, 1.0);    // open race pipes are bright enough
        sq1.bandpass(815, 14, SR); sq2.bandpass(1240, 11, SR);

        const double perCycle = spec.kind == Kind::TwoStroke ? 2 : 1;
        const double shown = spec.litres * (spec.kind == Kind::Rotary ? 2 : 1);
        peakTorque = spec.physical && spec.torqueNm > 0 ? spec.torqueNm * spec.torqueScale : 95 * shown * perCycle * (1 + 0.8 * spec.boostBar);
        const bool quad = spec.induction.find("quad") != std::string::npos, twin = quad || spec.induction.find("twin") != std::string::npos || spec.induction.find("parallel") != std::string::npos;
        turboEach = spec.physical && spec.powerHp > 0 ? std::sqrt(spec.powerHp / (quad ? 4 : twin ? 2 : 1) / 280) : spec.spool;   // the power says how big each wheel is
        idleHush = n <= 6 && banks.size() == 1 && !spec.diesel ? 0.35 : 0;
        exFlowRef = shown * 1e-3 * perCycle * 1.1 * spec.redline / 120 * 0.42;
        gTop = spec.redline * 2 * PI / 60 / (spec.vmax / 3.6);
        if (spec.physical && spec.gearbox == Gearbox::CVT && !spec.ratios.empty()) cvtRatio = spec.ratios.front();
    }

    // Run on a virtual dyno for a moment and set each microphone to the same level,
    // so exLevel / inLevel / mechLevel mean the same thing for every engine.
    void calibrateLevels() {
        Engine t(spec, false);
        t.ignition = true; t.holdRpm = true; t.gasTarget = t.pedal = 1; t.heat = 1; t.turbo = 1; t.cold = 0; t.coldNow = 0;
        t.omega = spec.redline * 0.7 * 2 * PI / 60;
        double e = 0, i = 0, m = 0; int k = 0;
        OnePole hL, hR, hI; hL.set(35); hR.set(35); hI.set(35);
        const int warm = static_cast<int>(SR * 0.45), total = static_cast<int>(SR * 0.85);
        t.spec.exLevel = t.spec.inLevel = t.spec.mechLevel = 1; t.muteExtras = true;
        for (int s = 0; s < total; ++s) {
            double a, b, c, d; t.step(a, b, c, d);
            a = hL.hp(a); b = hR.hp(b); c = hI.hp(c);
            if (s > warm) { e += a * a + b * b; i += c * c; m += d * d; ++k; }
        }
        gEx = 1 / std::sqrt(e / k + 1e-12);
        gIn = 1 / std::sqrt(i / k + 1e-12);
        gMech = 1 / std::sqrt(m / k + 1e-12);
        // Big engines are louder in the world; calibration used to erase that completely.
        // Keep a modest spread (roughly +-2 dB across the fleet) tied to displacement.
        const double loud = clampd(std::pow(std::max(spec.litres, 0.25) / 3.0, 0.22), 0.78, 1.35);
        gEx *= loud; gIn *= std::sqrt(loud);
    }
    bool muteExtras = false;

    // ---- geometry ------------------------------------------------------------
    double volume(double deg) const {
        if (far) { const double x = (deg < 0 ? deg + 720 : deg) * (1024 / 360.0); const int i = static_cast<int>(x); const double f = x - i; return volumes[i & 1023] * (1 - f) + volumes[(i + 1) & 1023] * f; }
        const double a = deg * PI / 180;
        if (spec.kind == Kind::Rotary) return Vc + Vd * 0.5 * (1 - std::cos(a));
        const double s = crankR * std::sin(a);
        return Vc + pistonA * (crankR + rodL - crankR * std::cos(a) - std::sqrt(rodL * rodL - s * s));
    }
    // Opening of a valve (smooth cam) or port (quick, square-ish) at an angle, 0..1.
    double opening(double ph, double open, double close) const {
        double u = (ph - open) / (close - open);
        if (u <= 0 || u >= 1) return 0;
        double s = far ? 16 * u * (1 - u) / (5 - 4 * u * (1 - u)) : std::sin(PI * u);
        return spec.kind == Kind::FourStroke ? s * s * (1.35 - 0.35 * s * s) : std::sqrt(s);
    }

    // ---- the driver's feet ----------------------------------------------------------
    static double travel(double now, double to, double secondsUp, double secondsDown) {
        return now + clampd(to - now, -DT / secondsDown, DT / secondsUp);
    }
    void pedals() {
        double gas = gasTarget;
        if (web.mode && web.curve != 0) gas = std::pow(gas, 1.0 + web.curve);
        if (web.mode && web.revHang && gas < 0.02 && rpm() > spec.idle * 1.6 && rpm() < spec.redline * 0.85 && (gear == 0 || clutchTarget > 0.5))
            gas = web.revHang * 0.08;
        pedal       = travel(pedal, gas, spec.pedalTime / tune.throttle, spec.pedalTime * (web.mode && web.revHang ? 0.55 + web.revHang * 0.9 : 0.55) / tune.throttle);
        brake       = travel(brake, brakeTarget, 0.25, 0.12);
        clutchPedal = travel(clutchPedal, clutchTarget, 0.09, 0.11);
    }

    // ---- gearbox: what the driver's hand, foot and the gearbox do during a shift ----------
    void beginShift(int to) {
        shiftFrom = gear; shiftTo = to; shifting = true; swapped = false; shiftT = matchedT = 0;
        quick = (spec.shiftTime < 0.1 || spec.gearbox == Gearbox::DCT || spec.gearbox == Gearbox::Sequential) && gear > 0 && to > gear;   // DCT / sequential: spark-cut upshifts, foot down
        powerShift = spec.converter && gear > 0 && to > gear;
        if (gear == 0) { bite = 0; locked = false; }
    }
    void swapGear() {
        gear = shiftTo; swapped = true; twist = 0;
        clunk = 6.0 + 9.0 * clampd(std::fabs(shaftT) / peakTorque, 0, 1);              // dogs / synchros engaging
    }
    void finishShift() {
        shifting = powerShift = false; shiftEase = 0; autoWait = std::max(spec.physical ? spec.shiftCooldown : 0.30, userHold); userHold = 0;
        if (queued) { const int q = queued; queued = 0; shift(q); }
    }
    void gearbox() {
        if (spec.physical && spec.gearbox == Gearbox::CVT && !spec.ratios.empty()) {
            const double lo = spec.ratios.back(), hi = spec.ratios.front(), radius = (spec.tire > 0 ? spec.tire : 2 * PI * 0.33) / (2 * PI);
            const double rpmWant = spec.idle + (spec.redline - spec.idle) * (0.28 + 0.62 * pedal), wheelW = wheel * finalRatio(1) * (spec.transferIncluded ? 1 : spec.transfer) / radius;
            const double target = wheelW > 1 ? clampd(rpmWant * 2 * PI / 60 / wheelW, lo, hi) : hi;
            cvtRatio += (target - cvtRatio) * DT * 3.0;
        }
        alpha += ((omega - lastOmega) / DT - alpha) * DT * 70; lastOmega = omega;          // crank acceleration
        want = pedal; cutSpark = false;
        double biteTo = 1, open = 0.045, close = 0.12;
        launchHold = (spec.physical ? spec.launchCtl : (spec.crackle >= 0.3 || spec.launchCtl)) && !spec.diesel && ignition && gear == 1 && !shifting
                     && brake > 0.35 && pedal > 0.75 && vel < 0.7;
        if (web.mode) {
            const bool trans = web.transbrake && spec.gearbox == Gearbox::Auto && brake > 0.35 && gear == 1 && !shifting && vel < 0.7;
            if (web.two || trans) launchHold = ignition && gear == 1 && !shifting && brake > 0.35 && pedal > 0.60 && vel < 0.7;
            if (web.burnout && brake > 0.15 && pedal > 0.3) launchHold = false;
            if (trans && !web.burnout && pedal > 0.05) { bite = 0; locked = false; }
            const bool rolling = web.rollAls && gear > 0 && vel > 3 && brake > 0.15 && pedal > 0.15;
            if (rolling && !web.rolling) web.rollSpeed = vel;
            if (!rolling) web.rollSpeed = 0;
            web.rolling = rolling ? 1 : 0;
            if (web.rolling) { want = 0.28 + 0.45 * pedal; if (rpm() > web.rollRpm * 0.98) want *= 0.60; }
        }

        if (shifting) {
            shiftT += DT;
            const double S = spec.shiftTime * (automatic && !quick && spec.shiftTime >= 0.1 ? clampd(1.55 - 1.05 * pedal, 0.65, 1.55) : 1.0), idleW = spec.idle * 2 * PI / 60, redW = spec.redline * 2 * PI / 60;   // automatics shift soft cruising, firm at full throttle
            const double wt = std::max(wheel * drivetrain(shiftTo), idleW);             // crank speed the new gear needs
            if (shiftTo == 0) {                                                            // out of gear
                biteTo = 0; open = 0.025;
                if (bite < 0.05 || gear == 0) { swapGear(); bite = 1; locked = false; finishShift(); }
            } else if (powerShift) {                                                       // torque converter automatic: never lets go of the engine
                if (!swapped && shiftT > S * 0.35) {
                    swapGear(); clunk *= 0.5;
                    if (shiftTo < 2) locked = false;
                    // The oncoming clutch carries the engine and pulls it down to the new gear in the rest of the shift time.
                    shiftCap = clampd(std::max(0.0, torqueLP) * 0.75 + spec.inertia * std::max(0.0, omega - wt) / (S * 0.55), 0.12 * peakTorque, 2.3 * peakTorque);
                }
                shiftEase = travel(shiftEase, swapped ? 1 : 0, 0.02, 0.05);
                if (swapped && ((omega - wt) < 0.02 * redW + (locked ? 0 : 0.06 * omega) || shiftT > S * 2)) finishShift();
            } else if (quick) {                                                            // sequential / dual clutch, foot stays down
                cutSpark = !(swapped && omega < wt * 1.05) && shiftT < S * 1.2 + 0.15;
                open = S * 0.3; close = S * 0.6;
                biteTo = swapped ? 1 : 0;
                if (!swapped && bite < 0.1 && shiftT > S * 0.5) { swapGear(); locked = true; }
                if (swapped && bite > 0.99 && !cutSpark) finishShift();
            } else if (shiftTo > shiftFrom && shiftFrom > 0) {                              // foot lifts, clutch, lever, clutch, foot down
                want = swapped ? pedal * smooth01((bite - 0.25) / 0.6) : 0;
                biteTo = swapped || shiftT < 0.03 ? 1 : 0;
                close = S * 0.8;
                if (!swapped && bite < 0.05 && shiftT > S * 0.6) { swapGear(); locked = wt > idleW * 1.1; }
                if (swapped && bite > 0.99) finishShift();
            } else {                                                                       // down: blip the gas to match revs
                if (!swapped && bite < 0.05 && shiftT > S * 0.5) { swapGear(); locked = wt > idleW * 1.1 && (!spec.converter || (shiftTo > 2 && pedal < 0.8)); bite = 0; }
                const double ahead = omega + alpha * 0.050;                                 // where the revs are heading
                if (std::fabs(omega - wt) < 0.030 * redW) matchedT += DT;
                const bool fast = spec.gearbox == Gearbox::DCT || spec.gearbox == Gearbox::Sequential;   // these blip and grab at once
                const bool ready = swapped && (matchedT > (fast ? 0.004 : 0.012) || shiftT > S + (fast ? 0.25 : 0.50));
                biteTo = ready ? 1 : 0; close = fast ? 0.06 : 0.10;
                const double blip = clampd(9.0 * (wt * 1.01 - ahead) / redW + 0.05, 0, spec.converter ? 0.30 + 0.65 * pedal : 0.95);
                want = ready ? std::max(pedal * smooth01((bite - 0.2) / 0.6), blip * (1 - bite) * 0.4) : blip;
                if (ready && bite > 0.99) finishShift();
            }
        } else if (automatic) automaticShifts();
        bite = travel(bite, biteTo, close, open);

        // Traction control: closes the throttle a little and drops the odd spark.
        if (tcOn && gear > 0 && !launchHold && pedal > 0.03) {
            const double over = slip - 0.17;                                            // aim for the peak of the tyre's grip
            tcHeld = clampd(tcHeld + over * DT * (over > 0 ? 9 : 14), 0, 0.8);
            tcCut = clampd(tcHeld + 0.6 * over, 0, 0.9) * (tcHeld > 0 ? 1 : 0);
        } else tcHeld = tcCut = 0;
        want *= 1 - 0.8 * tcCut;
    }
    void automaticShifts() {
        if (autoWait > 0) { autoWait -= DT; return; }
        const double red = spec.redline, r = rpm();
        if (!ignition || r < spec.idle * 0.7) return;
        if (gear == 0) { if (pedal > 0.03) shift(+1); return; }
        if (lineHeld) return;
        if (spec.physical && spec.gearbox == Gearbox::CVT) { if (gear != 1) shift(1 - gear); return; }
        // Light throttle: shift as soon as the next gear pulls cleanly. Full throttle: at the shift point.
        const bool self = spec.gearbox == Gearbox::Auto || spec.gearbox == Gearbox::DCT;
        const double early = self ? 0.21 : 0.29, late = spec.physical ? spec.shiftUp : 0.975;
        const double up = std::max(spec.idle * (self ? 2.0 : 1.8), red * (early + (late - early) * pedal));
        const double full = tune.autoDown > 0 ? tune.autoDown : 0.72;                    // kickdown point at full throttle
        const double down = red * std::max(std::min(0.17, full) + std::max(0.0, full - 0.17) * pedal, brake > 0.1 ? 0.32 + 0.34 * brake : 0.0);
        const bool coupled = locked || (spec.converter && converterSlip < 0.12);
        if (spec.physical && gear < spec.gears && pedal > 0.92 && r >= red * spec.shiftUp && std::fabs(slip) < 0.28) { shift(+1); return; }
        if (gear < spec.gears && coupled && pedal > 0.02 && r > up && gearRpm(gear + 1) > spec.idle * 1.3 && std::fabs(slip) < 0.25) shift(+1);
        else if (gear > 1 && gearRpm(gear - 1) < down && (!spec.physical || (gearRpm(gear - 1) > spec.idle * 1.35 && (pedal > 0.72 || brake > 0.12 || r < red * 0.28)))) {
            int to = gear - 1;                                                          // kickdown goes straight to the right gear
            if (self && pedal > 0.72) while (to > 1 && gearRpm(to - 1) < down) --to;
            shift(to - gear);
        }
    }

    // ---- idle control, limiter, turbo --------------------------------------------------
    void controls() {
        const double r = rpm(), red = spec.redline;
        thrLP += (want > thrLP ? kOpen : kClose) * (want - thrLP);

        // Warm-up: a cold engine idles fast, drags more and burns rougher until it warms.
        if (coolT > 0 && omega < 1 && (coolT -= DT) <= 0) { setCold(1); start(); }
        if (!ignition) cold += (1 - cold) * DT * 0.004;
        else cold = clampd(cold * (1 - DT * (0.16 + 0.55 * clampd(thrLP + 0.3 * r / red, 0, 1))), 0, 1);
        coldNow = cold;
        const double idleTarget = spec.idle * (1 + (spec.diesel ? 0.20 * coldNow : 0.34 * coldNow * coldNow)) * (1 + 0.38 * startFlare * (0.35 + 0.65 * coldNow));   // the catch flare: jump, then settle to the cold idle

        if (valveMode == 2) {   // automatic exhaust valve: shut for a quiet cruise, wide open when asked
            if (thrLP > 0.45 || r > red * 0.55) valveAutoOpen = true;
            else if (thrLP < 0.22 && r < red * 0.38) valveAutoOpen = false;
        }

        // Cam phaser follows load and revs; a two-stage cam (VTEC) needs warmth, revs and load.
        const double vvtWant = spec.vvt * smooth01((r / red - 0.25) / 0.5) * (0.35 + 0.65 * thrLP);
        vvtNow += (vvtWant - vvtNow) * DT * 2.5;
        if (spec.vtecAt > 0) {
            if (!vtecOn && r > spec.vtecAt && thrLP > 0.22 && coldNow < 0.4) vtecOn = true;
            else if (vtecOn && r < spec.vtecAt * 0.88) vtecOn = false;
        }
        vtecState = travel(vtecState, vtecOn ? 1 : 0, 0.035, 0.05);

        // Cylinder deactivation: light, steady cruise in a high gear only, with a delay to switch.
        const bool deactWant = spec.deact && ignition && !spec.diesel && spec.kind == Kind::FourStroke
                            && gear >= 3 && locked && !shifting && pedal < 0.38 && brake < 0.05
                            && thrLP < 0.34 && r > 950 && r < 2750 && vel > 14 && coldNow < 0.5;
        deactT = deactWant ? deactT + DT : 0;
        if (deactT > 0.35) deactOn = true;
        if (!deactWant || pedal > 0.48 || r > 3100) deactOn = false;

        // Compression-release brake: fuel off, exhaust cracked near compression TDC (see stepFourStroke).
        jakeOn = spec.jake && spec.diesel && ignition && gear > 0 && !shifting && pedal < 0.02 && thrLP < 0.02
              && r > spec.idle * 1.5 && locked;

        // Idle governor: bleeds in just enough air (diesel: fuel) to keep the engine turning.
        // The error comes from the raw crank speed, pulse by pulse: answering each firing is what
        // keeps a light flywheel steady. Gains shrink with the flywheel, and the slow average
        // (rpmFast) only decides whether trimming is allowed at all, so ripple cannot freeze it.
        const double gScale = clampd(std::sqrt(spec.inertia / 0.12), 0.35, 1.0);
        rpmFast += (r - rpmFast) * DT * 16 * gScale;
        const double err = clampd((idleTarget - r) / idleTarget, -1, 1);
        rateLP += ((r - lastRpm) / (DT * idleTarget) - rateLP) * DT * 12;    // idle speeds gained per second
        lastRpm = r;
        if (ignition && !holdRpm && rpmFast < idleTarget * 2.2 && thrLP < 0.03 && catchT <= 0 && !(gear > 0 && (locked || (spec.converter && err < 0 && vel > 0.5))))
            idleTrim = clampd(idleTrim + clampd(err, -0.3, 0.3) * DT * (spec.diesel ? 0.35 : 0.045 * gScale), 0.0005, spec.diesel ? 0.45 : 0.08);
        // An automatic in gear leans on the engine at a stop: feed that load forward, and catch a deep dip before it stalls.
        creepLoad += ((spec.converter && gear > 0 && !locked ? clampd(shaftT / (peakTorque * std::max(1.0, convMult)), 0, 0.4) : 0) - creepLoad) * DT * 12;
        const double save = spec.converter && gear > 0 ? std::max(0.0, err - 0.12) : 0;
        if (spec.diesel) { thr = clampd(std::max(thrLP, clampd(idleTrim + 0.30 * err + creepLoad + save, 0, 0.7)), 0, 1); idleAir = 0; }
        else             { thr = clampd(thrLP, 0, 1); idleAir = clampd(idleTrim + 0.020 * gScale * err - 0.002 * gScale * rateLP + 0.10 * creepLoad + 0.12 * save, 0, 0.12 + 0.10 * creepLoad + 0.12 * save); }
        idleSpark = r < idleTarget * 1.5 && thr < 0.05 ? clampd(1 + 1.5 * err, 0.70, 1.15) : 1;
        if (!ignition) thr = idleAir = 0;
        // Anti-lag: hold the throttle cracked open off-throttle so air keeps reaching the exhaust.
        lagOn = spec.antilag > 0 && spec.blown == Blown::Turbo && ignition && !spec.diesel
             && want < 0.05 && thrLP < 0.10 && r > spec.idle * 2.0 && coldNow < 0.6 && lagLeft > 0;
        if (want > 0.2) lagLeft = 2.5; else if (vel < 1) lagLeft -= DT;       // standing still it gives up after a moment
        if (web.mode && (web.als || web.rolling || web.brakeBoost) && spec.blown == Blown::Turbo && ignition && !spec.diesel && r > spec.idle * 1.6) {
            if (web.rolling || (web.brakeBoost && brake > 0.15 && pedal > 0.15) || (web.als && want < 0.08)) lagOn = true;
        }
        if (lagOn) thr = std::max(thr, 0.14 + 0.10 * (web.mode && (web.als || web.rolling || web.brakeBoost) ? 0.9 : spec.antilag));

        // Rev limiter: cuts the spark until the revs have dropped a little. Holding the brake
        // and the gas in first gear uses it as launch control, at a lower speed.
        double lim = launchHold ? spec.idle + spec.launchAt * (red - spec.idle) : red;
        if (spec.physical && spec.limiterRpm > 0 && !launchHold) lim = spec.limiterRpm;
        if (spec.physical && launchHold && spec.launchTarget > 0) lim = spec.launchTarget;
        if (web.mode && launchHold && (web.two || web.transbrake)) lim = std::min(web.launchRpm, red * 0.98);
        if (launchHold && tune.two > 0) lim = std::min(tune.two, red * 0.98);
        if (web.mode && web.rolling && rpm() > web.rollRpm) lim = std::min(lim, web.rollRpm);
        limiterTarget = lim; softCut = 0;
        if (spec.physical && spec.limitStyle == Limit::Soft && !launchHold) {
            softCut = holdRpm ? 0 : clampd((r - lim * (1 - spec.limiterDrop)) / (lim * 0.045), 0, 1);
            limiting = softCut > 0.55; cutRate = 0;
        } else if (spec.physical && spec.limiterHz > 0) {
            limitRelease = std::max(0.0, limitRelease - DT);
            const bool wall = r >= lim * (1 - spec.limiterDrop * 0.25), eligible = !holdRpm && (gear == 0 || launchHold || !automatic || gear >= spec.gears || (r > lim * 1.01 && autoWait > 0));
            if (eligible && wall && !limiting && limitRelease <= 0) { limiting = true; limitHold = spec.limiterDuty / spec.limiterHz; ++cutCount; }
            if (limiting) { limitHold -= DT; if (limitHold <= 0) { limiting = false; limitRelease = (1 - spec.limiterDuty) / spec.limiterHz; } }
            if (eligible && r > lim * (1 + spec.limiterDrop * 0.50)) { limiting = true; limitHold = std::max(limitHold, 0.001); }
            if (!wall && r < lim * (1 - spec.limiterDrop)) { limiting = false; limitRelease = 0; }
            if (spec.limitStyle == Limit::Fuel) fuelLimiting = limiting && !launchHold;
            if (spec.limitStyle == Limit::Soft) softCut = limiting ? 0.85 : 0;
            cutRate = spec.limiterHz;
        } else if (spec.limitStyle == Limit::Soft && !launchHold) {         // retard and weaken, revs settle on the soft wall
            if (!holdRpm) softCut = clampd((r - lim) / (0.045 * red), 0, 1);
            limiting = softCut > 0.55;
        } else if (spec.limitStyle == Limit::Fuel && !launchHold) {  // fuel cut: the charge still leaves, and pops
            if (fuelLimiting) { limitHold -= DT; if (limitHold <= 0 && r < lim * 0.978) { fuelLimiting = false; limiting = false; } }
            else if (r > lim && !holdRpm) { fuelLimiting = true; limiting = true; limitHold = 0.012; }
        } else {                                                    // spark cut; also the two-step launch limiter (fuel keeps flowing and pops)
            if (limiting) { limitHold -= DT; if (limitHold <= 0 && r < lim * 0.978) limiting = false; }
            else if (r > lim && !holdRpm) { limiting = true; limitHold = 0.012; }
        }

        // Overrun: most injected engines stop fuelling when you lift off, and ease it back in near idle.
        overrun = want < 0.02 && thrLP < 0.08 && !spec.diesel && r > spec.idle * (overrun ? 1.5 : 2.0);
        if (lagOn) overrun = false;                                 // anti-lag keeps fuelling off-throttle
        fuelCut = clampd(fuelCut + DT * (overrun ? 7.0 : (want > 0.02 ? -40.0 : -4.0)), 0, 1);
        if (lagOn) fuelCut = 0;
        const bool wasCranking = catchT > 0;
        if (catchT > 0) catchT -= DT;                                   // still cranking, not caught yet
        if (wasCranking && catchT <= 0 && flarePending) { startFlare = 1; flarePending = false; }   // caught: the flare
        startFlare = clampd(startFlare - startFlare * DT * 0.55, 0, 1);
        spark = ignition && !cutSpark && !(limiting && (spec.limitStyle == Limit::Spark || launchHold)) && catchT <= 0;   // launchHold: two-step cut applies to every limiter style
        // The first charge to fire after a cut lights whatever the cut left in the pipe: the crack
        // on an upshift and the hammering of a limiter.
        const bool cutting = !spark || fuelLimiting;
        if (wasCut && !cutting && r > spec.idle * 1.5)
            for (auto& b : banks) if (b.popAt <= 0) { b.popAt = 0.36 * 60 / r; b.popGain = 0.35 + 0.65 * spec.crackle; }
        wasCut = cutting && ignition && catchT <= 0;

        if (starter > 0) { starter -= DT; if (r > spec.idle * 0.7) starter = 0; }
        else if (ignition && !holdRpm && rpmFast < spec.idle * 0.35) starter = 2.0;          // about to stall: crank it again

        // Forced induction
        if (spec.blown == Blown::Turbo) {
            double drive = clampd(exFlow / exFlowRef, 0, 1.6);
            double target = std::min(1.0, std::pow(drive, 0.8) * (0.25 + 0.75 * thr));
            if (lagOn) target = std::max(target, 0.35 + 0.45 * (web.mode && (web.als || web.rolling || web.brakeBoost) ? 0.9 : spec.antilag));
            if (launchHold && tune.launchBoost > 0) target = std::max(target, std::min(1.0, tune.launchBoost / std::max(0.01, spec.boostBar)));
            double tau = (target > turbo ? 0.55 : 0.85) * spec.spool * tune.turboSize;
            turbo += (target - turbo) * DT / tau;
            boost = spec.boostBar * 1e5 * turbo * turbo;
            if (lastThr - thrLP > 0.35 && boost > 0.22e5 && bovT <= 0 && spec.bov != Valve::None && !(web.mode && lagOn)) {
                bovT = spec.bov == Valve::BlowOff ? 0.55 : 0.95; surge.bandpass((620 + 520) / turboAir, 2.2, SR); chopRate = chopAmp = 1;
                bovAmp = clampd(boost / (spec.boostBar * 1e5), 0, 1); bovPhase = 0;
                if (spec.bov == Valve::BlowOff) turbo *= 0.8;
            }
            lastThr += (thrLP - lastThr) * DT * 9;
        } else if (spec.blown == Blown::Roots) {
            // Roots blower with a bypass valve: it takes a moment to close (full boost) or open (none).
            const double wantBoost = smooth01(thr * 1.3) * clampd(r / red * 1.8, 0, 1);
            rootsBoost += (wantBoost - rootsBoost) * DT * (wantBoost > rootsBoost ? 7.0 : 10.0);
            boost = spec.boostBar * 1e5 * rootsBoost * tune.pulley;
        } else if (spec.blown == Blown::Centrifugal) {
            // Gear-driven impeller (9.2x crank on the Kawasaki H2): boost rises with the square of speed.
            const double x = clampd(r / red, 0, 1.05);
            boost = std::min(spec.boostBar * 1e5 * tune.pulley, spec.boostBar * 1e5 * tune.pulley * x * x * (0.15 + 0.85 * smooth01(thr * 1.35)));
        }
        boost *= 0.80 + 0.20 * tune.intercooler;
        if (web.mode && web.gearBoost && spec.blown == Blown::Turbo && gear > 0) {
            const double factor = gear == 1 ? 0.60 : gear == 2 ? 0.78 : gear == 3 ? 0.90 : 1.0;
            boost *= factor;
        }
        web.boost = boost / 1e5;
        double load = clampd(exFlow / exFlowRef, 0, 1);
        heat += (load - heat) * DT * 1.2;
    }
    bool spark = false, wasCut = false;
    double kOpen = 0, kClose = 0;                                       // throttle plate speed

    // ---- combustion ------------------------------------------------------------
    // Called once per cycle: decides how much heat this charge will release and when.
    void armCombustion(Cylinder& c) {
        c.firing = false;
        if (c.dead) { c.burning = false; return; }            // lifters collapsed: no fuel, no spark, no breath
        const double n = clampd(rpm() / spec.redline, 0, 1);
        const double fresh = clampd(c.mf / std::max(c.m, 1e-9), 0, 1), residual = 1 - fresh;
        const double fuelMix = 2.55e6;                                   // J per kg of mixture
        double eff = 1, late = 0;
        c.burning = false;
        c.drift = 0.88 * c.drift + 0.475 * rng.gauss();                 // slow swirl and mixture changes, about 1 wide
        const double each = clampd(1 + 0.045 * c.drift, 0.86, 1.14) * c.trim;
        if (web.mode && web.two && launchHold && limiting && spec.diesel) return;

        if (spec.diesel) {
            if (!ignition || catchT > 0 || fuelLimiting || jakeOn) return;
            if (spec.limitStyle != Limit::Soft && limiting) return;
            if (web.mode && web.misfire && rng.uni() < 0.07 * (1 - 0.6 * pedal)) { ++web.missed; return; }
            double full = c.mf * 1.75e6;
            c.Q = full * std::min(1.0, thr) * (1 + spec.burnVar * (1 + 0.8 * coldNow) * rng.gauss()) * each;
            c.Q *= 1 - 0.35 * shiftEase;
            if (softCut > 0) c.Q *= 1 - 0.92 * softCut;
            if (rpm() > spec.redline * 0.97) c.Q *= clampd((spec.redline * 1.03 - rpm()) / (spec.redline * 0.06), 0, 1);
            c.burnStart = -9 - 7 * n; c.burnDur = 62;
            c.burning = c.Q > 0; c.firing = c.burning; c.xb = 0;
            c.mf *= 1 - 0.9 * clampd(c.Q / std::max(full, 1e-9), 0, 1);      // oxygen used up
            return;
        }
        // Exhaust gas left in the cylinder slows and sometimes kills the burn -> lumpy idle.
        double dil = clampd((residual - 0.16) / 0.40, 0, 1);
        // Combustion is steadier at full load than at idle.
        const double steady = 1 - 0.65 * clampd(pPlenum / PATM, 0, 1);
        eff = 1 - 0.45 * dil + (spec.burnVar * steady * 1.4 + 0.16 * dil) * (1 + 0.7 * coldNow) * rng.gauss();
        if (tune.lope > 0 && rpm() < spec.idle * 1.5) eff *= 1 - tune.lope * (0.12 + 0.38 * std::fabs(rng.gauss()));
        if (tune.afr > 0) eff *= clampd(1 - std::fabs(tune.afr - 13.1) * 0.025, 0.72, 1.05);
        if (tune.fuel > 0) eff *= tune.fuel == 1 ? 1.025 : tune.fuel == 2 ? 1.045 : 1.07;
        eff *= 1 - 0.08 * coldNow;                            // a cold charge burns weakly and unevenly
        eff *= 1 - 0.35 * shiftEase;                          // automatic gear change: spark pulled back
        if (softCut > 0) eff *= 1 - 0.92 * softCut;           // soft limiter: weaker and later, never a bang
        bool fire = spark && !fuelLimiting && !(rng.uni() < (dil - 0.62) * 0.9) && !(rng.uni() < tcCut * 0.5);
        if (web.mode && web.misfire && fire && !spec.flap && rng.uni() < 0.09 * (1 - 0.6 * pedal)) { fire = false; ++web.missed; }
        if (lagOn && fire && rng.uni() < 0.22 * spec.antilag) fire = false;              // some charges leave whole and go off in the manifold
        if (lagOn && fire) { late = 38 + 20 * spec.antilag * rng.uni(); eff *= 0.55; }   // burn in the exhaust, spool the turbo

        double crack = crackleOn ? spec.crackle : 0.0;   // the driver's crackle switch
        if (web.mode && crack > 0 && fuelCut > 0) crack = std::min(1.0, crack * (0.55 + 0.9 * web.load));
        if (fire && fuelCut > 0) {
            // On the overrun a crackle tune fires a few cylinders very late, straight into the exhaust.
            if (rng.uni() < crack * 0.45 * fuelCut) { late = 48 + 25 * rng.uni(); eff *= 0.95; }
            else if (rng.uni() < fuelCut) { banks[c.s.bank].fuel += c.mf * crack * 0.6; return; }
        }
        if (!fire) {
            if (catchT <= 0) banks[c.s.bank].fuel += c.mf * (0.25 + crack);        // unburnt mixture leaves
            return;
        }
        c.Q = c.mf * fuelMix * clampd(eff, 0.1, 1.25) * each * idleSpark;
        double adv = 9 + 17 * n + 6 * (1 - clampd(pPlenum / PATM, 0, 1)) - 6 * dil;
        if (spec.boostBar > 0) adv -= 5 * boost / (spec.boostBar * 1e5);
        adv += tune.timing - 10 * shiftEase;
        if (softCut > 0) adv -= 42 * softCut;                 // retarded towards (and past) TDC
        if (lagOn) adv -= 18 * spec.antilag;
        if (coldNow > 0.02 && !spec.diesel) adv -= 16 * coldNow * (1 - clampd(thr * 2, 0, 1));   // late spark heats the pipes: a deep, hollow cold idle
        c.burnStart = -adv + late + 1.3 * c.drift;
        c.burnDur = spec.burnDur * (1 + 0.55 * dil) * (1 + 0.08 * steady * rng.gauss());
        c.burning = c.firing = true; c.xb = 0;
        c.mf *= 0.02;                                                    // burnt: no longer fresh mixture
    }

    double burnHeat(Cylinder& c, double ph) {                            // ph: -360..360 around TDC
        if (!c.burning || ph < c.burnStart) return 0;
        double u = (ph - c.burnStart) / c.burnDur, x;
        if (u >= 1) { x = 1; c.burning = false; }
        else {
            x = 1 - std::exp(-6 * u * u * u);
            if (spec.diesel) {                                           // premixed "clack", then the slow burn
                double p = clampd(u / 0.085, 0, 1);
                double share = 0.34 - 0.20 * thr;
                x = share * p * p * (3 - 2 * p) + (1 - share) * (1 - std::exp(-4.6 * u));
            }
        }
        double dq = c.Q * std::max(0.0, x - c.xb);
        c.xb = std::max(c.xb, x);
        return dq;
    }

    // Shared by all engine types: compression/expansion, heat release, wall losses, crank torque.
    void compress(Cylinder& c, double Vn, double ph, double dTheta, double under, double& torque, double& knock) {
        const double P0 = c.P, r = (Vn - c.V) / Vn;
        c.P *= 1 - GAM * r + 0.5 * GAM * (GAM - 1) * r * r;
        double dq = burnHeat(c, ph);
        c.T = c.P * Vn / (c.m * RGAS);
        const double hA = 1500 * pistonA * (0.25 + c.P * 4e-7) * (0.4 + omega * 2.2e-3);
        dq -= hA * (c.T - 460) * DT * 2.2;
        c.P += (GAM - 1) * dq / Vn;
        if (c.P < 3000) c.P = 3000;
        if (dTheta > 1e-7) torque += (0.5 * (P0 + c.P) - under) * (Vn - c.V) / dTheta;
        knock += c.P - P0;
        c.V = Vn;
    }

    void exhaustFlow(Cylinder& c, double A) {
        Header& h = headers[c.header];
        if (A <= 1e-9) { c.Ux = 0; return; }
        double Up;
        const double Pp = PATM + 2 * h.pipe.outB + h.pipe.Z * (h.Ulast - c.Ux);
        const double md = valveFlow(c.P, c.T, c.V, Pp, 850, h.pipe.Z, A, Up);
        moveMass(c, md, 850, 0);
        Up *= (1 + 0.04 * spec.exNoise * rng.bi());               // turbulent jet at the valve
        c.Ux = Up; h.U += Up;
        exFlow += std::max(0.0, md) * DT * 6;
    }

    // Move mass across a cylinder boundary (md > 0 leaves). fresh: share of incoming gas that can burn.
    void moveMass(Cylinder& c, double md, double Tin, double fresh) {
        const double dm = md * DT;
        if (dm >= 0) {
            double f = std::min(0.5, dm / c.m);
            c.P -= GAM * RGAS * c.T * dm / c.V;
            // Two-stroke ports aim the fresh charge away from the exhaust, so mostly burnt gas leaves first.
            const double lost = spec.kind == Kind::TwoStroke ? 0.3 : 1.0;
            c.m *= 1 - f; c.mf = std::min(c.mf * (1 - f * lost), c.m * 0.97);
        } else {
            c.P -= GAM * RGAS * Tin * dm / c.V;
            c.m -= dm; c.mf -= dm * fresh;
        }
        c.P = std::max(c.P, 3000.0);
        c.T = c.P * c.V / (c.m * RGAS);
    }

    // ---- four-stroke piston and rotary -------------------------------------------
    void stepFourStroke(Cylinder& c, double dTheta, double& torque, double& knock, double& runnerFlow) {
        double sh = thetaDeg - c.s.fireDeg;
        if (sh < 0) sh += cycle;
        const double a = sh * norm;                                      // 0..720, 0 = firing TDC
        const double ph = a > 360 ? a - 720 : a;
        c.dead = deactOn && (c.idx % 2 == 1);                 // every second firing, so the rest stay even
        if (c.lastPh < 0 && ph >= 0 && ignition && catchT <= 0 && !c.dead && c.firing) ++firings;
        if (c.lastPh < -75 && ph >= -75) armCombustion(c);
        valveTicks(c, a);
        c.lastPh = ph;

        // Phaser advance narrows with revs; a two-stage cam opens earlier, closes later and lifts more.
        const double ivO = spec.ivo - vvtNow - 10 * vtecState - tune.cam, ivC = spec.ivc - vvtNow + 34 * vtecState + tune.cam;
        const double exO = spec.evo - 0.6 * vvtNow - 12 * vtecState - tune.cam, exC = spec.evc - 0.6 * vvtNow + 30 * vtecState + tune.cam;
        const double lift = (1 + 0.32 * vtecState + tune.cam * 0.006) * (c.dead ? 0 : 1);

        compress(c, volume(a), ph, dTheta, PATM, torque, knock);
        exhaustFlow(c, Aex * lift * opening(a, exO, exC));
        if (jakeOn && !c.dead && a > 340 && a < 372)          // compression release just before TDC
            exhaustFlow(c, Aex * 1.6 * opening(a, 342, 370));

        c.runner.arrive(1.0);
        double Up = 0;
        const double Aiv = Ain * lift * opening(a, ivO, ivC);
        if (Aiv > 1e-9) {
            const double Pp = PATM + 2 * c.runner.outB;
            const double md = valveFlow(c.P, c.T, c.V, Pp, 315, c.runner.Z, Aiv, Up);
            intakeMass(c, md);
        }
        finishRunner(c, Up, runnerFlow);
    }

    void intakeMass(Cylinder& c, double md) {
        if (md >= 0) { c.back += md * DT * (1 - c.mf / c.m); moveMass(c, md, 315, 1); }
        else {
            double burnt = std::min(c.back, -md * DT);                    // re-breathes its own exhaust first
            c.back -= burnt;
            moveMass(c, md, 315 + 250 * burnt / std::max(1e-12, -md * DT), 1 - burnt / std::max(1e-12, -md * DT));
        }
    }
    void finishRunner(Cylinder& c, double Up, double& runnerFlow) {
        const double plen = pPlenum - PATM;
        const double inF = c.runner.outB + c.runner.Z * Up;
        const double inB = plen - c.runner.outF;
        runnerFlow += (c.runner.outF - inB) * c.runner.Y;
        c.runner.send(inF, inB);
    }

    // ---- two-stroke: ports plus crankcase pumping ----------------------------------
    void stepTwoStroke(Cylinder& c, double dTheta, double& torque, double& knock, double& runnerFlow) {
        double a = thetaDeg - c.s.fireDeg;
        if (a < 0) a += 360;
        const double ph = a > 180 ? a - 360 : a;
        if (c.lastPh < 0 && ph >= 0 && ignition && catchT <= 0 && !c.dead && c.firing) ++firings;
        if (c.lastPh < -75 && ph >= -75) armCombustion(c);
        c.lastPh = ph;

        const double Vn = volume(a);
        const double Vcc = 2.5 * Vd - (Vn - Vc), VccOld = 2.5 * Vd - (c.V - Vc);
        c.Pcc *= std::pow(VccOld / Vcc, 1.35);
        compress(c, Vn, ph, dTheta, c.Pcc, torque, knock);
        exhaustFlow(c, Aex * 2.3 * opening(a, spec.evo, 360 - spec.evo));

        // transfer ports: crankcase -> cylinder
        const double At = Ain * 1.9 * opening(a, spec.ivo, 360 - spec.ivo);
        if (At > 1e-9) {
            double U;
            const double md = valveFlow(c.P, c.T, c.V, c.Pcc, 330, GAM * c.Pcc * DT / Vcc, At, U);
            intakeMass(c, md);
            c.Pcc += GAM * RGAS * 330 * md * DT / Vcc;
        }
        // reed valve: intake -> crankcase, one way only
        c.runner.arrive(1.0);
        double Up = 0;
        const double Pp = PATM + 2 * c.runner.outB;
        if (Pp > c.Pcc) {
            const double md = valveFlow(c.Pcc, 330, Vcc, Pp, 305, c.runner.Z, Ain * 1.1, Up);
            c.Pcc -= GAM * RGAS * 305 * md * DT / Vcc;
        }
        finishRunner(c, Up, runnerFlow);
    }

    // ---- intake manifold, throttle and air inlet -------------------------------------
    void stepIntake(double runnerFlow, double& in) {
        duct.arrive(1.0);
        // The duct's engine end is at the throttle, its far end is the open inlet.
        const double open = spec.diesel ? 1.0 : std::min(1.0, 0.0004 + idleAir + std::pow(thr, 1.7));
        double Ud = 0;
        const double md = valveFlow(pPlenum, 320, Vpl, PATM + boost + 2 * duct.outB, 310, duct.Z, Athr * open, Ud);
        const double Pup = md >= 0 ? pPlenum : PATM + boost + 2 * duct.outB;
        pPlenum += 1.4 * DT / Vpl * (runnerFlow * pPlenum - md / std::max(1e-3, Pup) * RGAS * 312 * Pup);
        if (omega < 5) pPlenum += (PATM - pPlenum) * DT * 3;
        pPlenum = clampd(pPlenum, 0.12 * PATM, 6 * PATM);
        throttleFlow += 0.02 * (-md - throttleFlow);

        const double hiss = inNoise.lp(rng.bi()) * std::fabs(Ud) * duct.Z * 0.004;   // intake rush, kept under the engine note
        const double back = -ductTip.lp(duct.outF) * 0.96;
        in = duct.outF + back + hiss;
        duct.send(duct.outB + duct.Z * Ud, back);
    }

    // ---- exhaust system ----------------------------------------------------------------
    void stepExhaust(double& exL, double& exR) {
        exL = exR = 0;
        exFlow -= exFlow * DT * 6;
        for (auto& b : banks) {                                            // headers meet at the collector
            Pipe& p0 = b.pipes[0];
            double num = p0.Y * p0.outB, den = p0.Y;
            for (int h : b.heads) { num += headers[h].pipe.Y * headers[h].pipe.outF; den += headers[h].pipe.Y; }
            b.pj = (2 * num + afterfire(b)) / den;
        }
        const size_t np = banks[0].pipes.size();
        for (auto& b : banks) for (int h : b.heads) {
            Header& H = headers[h];
            H.pipe.send(H.pipe.outB + H.pipe.Z * H.U, b.pj - H.pipe.outF);
            H.Ulast = H.U;
        }
        for (auto& b : banks) b.fIn = b.pj - b.pipes[0].outB;

        for (size_t k = 0; k < np; ++k) {
            if (k + 1 < np) {
                double avg = 0;
                for (auto& b : banks) {
                    Pipe &p = b.pipes[k], &q = b.pipes[k + 1];
                    b.pj = 2 * (p.Y * p.outF + q.Y * q.outB) / (p.Y + q.Y);
                    avg += b.pj;
                }
                avg /= static_cast<double>(banks.size());
                const double mix = static_cast<int>(k) == spec.crossAfter ? spec.crossMix : 0;
                for (auto& b : banks) {
                    Pipe &p = b.pipes[k], &q = b.pipes[k + 1];
                    const double pj = b.pj + mix * (avg - b.pj);
                    const double nextIn = pj - q.outB;
                    p.send(b.fIn, pj - p.outF);
                    b.fIn = nextIn;
                }
            } else {
                for (auto& b : banks) {                                    // the tailpipe tip
                    Pipe& p = b.pipes[k];
                    const double back = -b.tip.lp(p.outF) * 0.88;
                    double rad = p.outF + back;
                    const double flow = std::fabs(p.outF - back);
                    p.send(b.fIn, back);
                    rad = b.air.lp(rad);
                    // Jet hiss gets an independent noise realisation per ear: the tone is one pipe, but
                    // tip turbulence is never heard identically from two ears, and sharing one noise
                    // sample collapses the top end to a point inside the head.
                    if (detail <= 0) { exL += rad * b.panL; exR += rad * b.panR; continue; }
                    double nzL = b.nL1.lp(rng.bi()); nzL -= b.nL2.lp(nzL);
                    double nzR = b.nR1.lp(rng.bi()); nzR -= b.nR2.lp(nzR);
                    b.jet += (flow * flow - b.jet) * DT * 40;
                    const double hs = flow * std::min(2.5, flow / (std::sqrt(b.jet) + 1)) * (0.004 + 0.004 * thr) * spec.exNoise * detail;   // a jet roars with the square of its flow: the hiss rides each pulse, never a layer over it
                    exL += (rad + b.aL.lp(nzL * hs)) * b.panL;
                    exR += (rad + b.aR.lp(nzR * hs)) * b.panR;
                }
            }
        }
    }

    // Unburnt mixture lighting up in the hot exhaust: the pops and bangs.
    double afterfire(Bank& b) {
        b.fuel -= b.fuel * DT * 1.6;
        if (!crackleOn) return 0;   // crackle switched off: unburnt fuel may leave, but it never lights up
        // Burble: the soft, irregular gurgle of a stock sport exhaust on the overrun. Not a bang -
        // short, weak pockets of leftover fuel catching in the manifold, several times a second,
        // never quite regular. A family car whispers it; a tuned car talks. Petrol only, hot only,
        // and only while the fuel is actually cut - it dies away before idle, like the real thing.
        double bur = 0;
        if (!spec.diesel && fuelCut > 0.3 && heat > 0.15) {
            const double history = web.mode ? 0.30 + 0.70 * web.load : 1;
            const double bf = (0.15 + 0.85 * spec.crackle) * history;
            if (b.burEnv < 0.02 && rng.uni() < DT * 16.0 * bf * fuelCut) {
                const double unit = Vd * 1.2;
                b.burAmp = unit * 55000 * 0.07 * bf * (0.4 + 0.8 * rng.uni());
                b.burEnv = 1; b.burTau = 0.004 + 0.006 * rng.uni();
            }
        }
        if (b.burEnv > 1e-3) { b.burEnv -= b.burEnv * DT / b.burTau; bur = clampd(b.burAmp * b.burEnv, -0.05, 0.16) * (1 + 0.35 * rng.bi()); }
        const double unit = Vd * 1.2, f = b.fuel / unit;
        auto bang = [&](double gain) {
            b.popAmp = std::min(f, 4.0) * gain * (0.45 + 0.55 * spec.crackle) * unit * 55000;
            b.popEnv = b.popTail = 1; b.popRise = 0; b.popTau = 0.0010 + 0.0022 * rng.uni();
            b.fuel *= 0.35;
            // One bang often lights the next slug of fuel, a firing interval behind it.
            if (rng.uni() < 0.75 * spec.crackle && !limiting) {
                b.popAt = 120.0 / std::max(rpm(), 600.0) / std::max<size_t>(1, b.heads.size()) * (0.9 + 0.3 * rng.uni());
                b.popGain = gain * (0.6 + 0.3 * rng.uni());
            }
        };
        if (b.popAt > 0 && (b.popAt -= DT) <= 0) { if (f > 0.10 && heat > 0.12 && !spec.diesel) bang(b.popGain * (0.7 + 0.5 * rng.uni())); }
        else if (b.popEnv < 0.02) {
            const double history = web.mode ? 0.30 + 0.70 * web.load : 1;
            if (f > 0.15 && heat > 0.12 && rng.uni() < DT * std::min(f, 6.0) * 7.0 * (0.03 + 1.25 * spec.crackle * spec.crackle) * history)   // only a tuned car bangs easily
                bang(0.25 + rng.uni());
        }
        if (b.popTail <= 1e-4) return bur;
        b.popEnv  -= b.popEnv * DT / b.popTau;
        b.popTail -= b.popTail * DT / (b.popTau * 4);
        b.popRise += (1 - b.popRise) * DT / 0.00012;
        // The burning pocket swells, then shrinks again as it cools: a crack, not a thud.
        // Limited so it never exceeds a strong blowdown pulse.
        const double swell = (b.popEnv - 0.25 * b.popTail) * b.popRise;
        return clampd(b.popAmp * 1.25 * swell, -0.25, 0.60) * (1 + 0.5 * rng.bi()) + bur;
    }

    // ---- a loose flap ---------------------------------------------------------------------
    // Gas pressure pushes the flap open, the pressure drops, the flap slaps shut, and again.
    // Nothing times it: the pitch comes from its tension, which is never steady.
    double flapSound() {
        const double n = clampd(rpm() / spec.redline, 0, 1);
        tank += DT * (thr > 0.05 ? (0.25 - tank) / 3.0 : (1 - tank) / 1.2);               // a long one runs out of pressure
        if (leak > 0) leak -= DT; else if (thr < 0.05 && rng.uni() < DT * 1.1) leak = 0.05 + 0.15 * rng.uni();   // at idle the tank keeps leaking past the flap, so it flutters instead of sitting shut
        const double to = std::sqrt(thr) * (1.3 + 1.7 * tank) * (spark ? 1 : 0.3) + (leak > 0 ? 1.9 : 0);
        push += (to - push) * DT / (to > push ? 0.02 : 0.25);

        const double tune = (50 + 45 * n) * (0.45 + 0.35 * std::min(push, 3.0)) * std::exp(30 * sway.lp(rng.bi()));      // Hz
        const double w = 2 * PI * tune, open = 0.1 * std::tanh(25 * std::max(0.0, flapX)), flow = open * std::sqrt(gut);
        gut = std::max(0.0, gut + DT * (90 * (push - gut) - 3500 * flow));
        const bool shut = flapX < 0;
        flapV += DT * (w * w * (gut - grip - flapX * (shut ? 4 : 1)) - w * (shut ? 1.6 : 0.25) * flapV);
        flapX += DT * flapV;
        if (!shut && flapX < 0) grip = 1 + 0.22 * rng.uni() * (rng.uni() < 0.12 * (1.6 - tank) ? 2 : 1);                  // sticks a little differently each time

        const double jet = flow * (1 + 0.10 * wet.lp(rng.bi()));                           // the air is turbulent
        const double y = soft.lp((jet - flowWas) * SR / 2000); flowWas = jet;
        return y + 0.7 * cheeks.run(y);
    }

    // ---- crankshaft, clutch, gearbox, car -----------------------------------------------
    double ratio(int g) const {
        if (g <= 0) return 0;
        if (spec.physical && spec.gearbox == Gearbox::CVT && !spec.ratios.empty()) return cvtRatio > 0 ? cvtRatio : spec.ratios.front();
        if (static_cast<int>(spec.ratios.size()) == spec.gears && g <= spec.gears)
            return spec.physical ? spec.ratios[g - 1] : gTop * spec.ratios[g - 1] / spec.ratios.back();
        if (spec.gears == 1) return gTop;
        double u = static_cast<double>(spec.gears - g) / (spec.gears - 1);
        return gTop * std::pow(spec.spread, std::pow(u, 1.12));
    }
    double finalRatio(int g) const {
        if (spec.physical && !spec.finalRatios.empty()) return spec.finalRatios[std::max(0, std::min(g - 1, static_cast<int>(spec.finalRatios.size()) - 1))];
        return spec.physical && spec.finalDrive > 0 ? spec.finalDrive : 1;
    }
    double drivetrain(int g) const {
        if (g <= 0) return 0;
        return spec.physical ? ratio(g) * finalRatio(g) * (spec.transferIncluded ? 1 : spec.transfer) / ((spec.tire > 0 ? spec.tire : 2 * PI * 0.33) / (2 * PI)) : ratio(g);
    }
    void stepCrank(double gasTorque) {
        const double n = omega * 60 / (2 * PI) / spec.redline;
        const double vol = spec.litres * 1e-3 * (spec.kind == Kind::Rotary ? 2 : 1);
        const double fmep = (0.55 + 0.45 * n + 0.75 * n * n) * 1e5 * spec.friction;
        const double strokes = spec.kind == Kind::TwoStroke ? 2 * PI : 4 * PI;
        double T = gasTorque;
        if (spec.physical && !spec.torqueCurve.empty() && spec.torqueNm > 0) {
            const double r = rpm(); double target = spec.torqueCurve.front().torque;
            for (size_t i = 1; i < spec.torqueCurve.size(); ++i) {
                const auto& a = spec.torqueCurve[i - 1]; const auto& b = spec.torqueCurve[i];
                if (r <= b.rpm) { target = a.torque + (b.torque - a.torque) * clampd((r - a.rpm) / std::max(1.0, b.rpm - a.rpm), 0, 1); break; }
                target = b.torque;
            }
            const double norm = std::max(1.0, spec.torqueNm), factor = clampd(target / norm, 0.30, 1.12);
            T *= (0.65 + 0.35 * factor) * spec.work;
        }
        if (web.mode && web.spray) T *= 1.28;
        if (tune.nitrous > 0 && pedal > 0.3 && rpm() > spec.idle * 1.3) T *= 1 + tune.nitrous;
        if (tune.intercooler != 1) T *= 0.90 + 0.10 * tune.intercooler;
        double drag = fmep * vol / strokes * (1 + 0.35 * coldNow);   // cold oil and fuel drag
        if (spec.blown == Blown::Roots) drag += 0.10 * boost * vol / strokes * 4;
        T -= omega > 0.5 ? drag : drag * omega * 2;

        if (starter > 0) {
            const double cranking = 27.0;                                   // rad/s, about 260 rpm
            T += std::max(0.0, cranking * 1.25 - omega) * peakTorque * 0.09;
        }
        torqueLP += (T - torqueLP) * DT * 14;
        showT += (T - showT) * DT * 5;

        double load = 0;
        if (spec.propeller) {
            const double wr = spec.redline * 0.97 * 2 * PI / 60;
            load = peakTorque * 0.92 * (omega / wr) * (omega / wr);
        } else {
            load = clutchTorque();
            const double driveScale = 0.94 * (spec.converter && gear > 0 && !locked ? convMult : 1.0);
            stepCar(load * drivetrain(gear) * driveScale * (web.mode && web.spray ? 1.12 : 1.0));
        }
        if (!holdRpm) omega = std::max(0.0, omega + (T - load) / spec.inertia * DT);
    }

    // The clutch is a friction plate in series with a springy driveline. It locks once both
    // sides turn together, and slips when asked for more torque than it is clamped for.
    double clutchTorque() {
        if (gear == 0) { twist = shaftT = 0; locked = false; converterSlip = 0; return 0; }
        const double idleW = spec.idle * 2 * PI / 60, redW = spec.redline * 2 * PI / 60;
        const double wg = wheel * drivetrain(gear), d = omega - wg;
        converterSlip = spec.converter ? clampd((omega - wg) / std::max(omega, 1.0), 0, 1) : 0;
        double engage = bite * (1 - smooth01(clutchPedal * 1.15));
        if (spec.converter && pedal < 0.03 && brake > 0.1 && vel < 2) engage *= 0.4;     // eases off while held at a stop
        convMult = 1;
        if (spec.converter && !locked) {
            // Fluid coupling: the pump absorbs K*w^2 and lets go as the turbine catches up, the stator
            // multiplies turbine torque until the coupling point (torque ratio 2.0 at stall, 1.0 at 0.85).
            // The lock-up clutch ties the two together from second gear on, once the slip is small.
            const double sr = clampd(wg / std::max(omega, 0.001), 0, 1.25);
            if (sr > (spec.physical ? spec.converterLock : 0.86) && gear > 1 && (gear > 2 || pedal < 0.8) && !shifting && bite > 0.9
                && clutchPedal < 0.1 && wg > idleW * 1.6) locked = true;
            else {
                const double stallW = spec.physical && spec.converterStall > 0 ? spec.converterStall * 2 * PI / 60 : std::max(idleW * 2.4, redW * 0.27);
                const double K = peakTorque / (stallW * stallW);
                const double Tp = K * omega * omega * std::pow(clampd((1 - sr) / 0.2, 0, 1), 0.7);
                convMult = sr < 0.85 ? 2.0 - 1.0 * (sr / 0.85) : 1.0;
                double T = sr <= 1.0 ? Tp * engage : -K * omega * omega * 0.6 * (sr - 1.0) * engage;
                T = clampd(T, -2.4 * peakTorque, (powerShift && swapped ? std::max(shiftCap, 0.3 * peakTorque) : 2.4 * peakTorque));
                twist = 0; shaftT = T * convMult;
                return T;                                       // engine sees pump torque; wheels see T*convMult
            }
        }
        if (locked && spec.converter && !shifting && (gear < 2 || wg < idleW * 1.35)) { locked = false; twist = 0; return shaftT = 0; }
        if (locked && !shifting && (wg < idleW * 0.90 || (pedal < 0.03 && wg < idleW * 1.12))) locked = false;
        if (!locked) {                                                    // pulling away: hold the revs up and let it slip
            const double lift = std::pow(pedal, 1.3);
            const double bitePoint = idleW * 1.42 * (1 - lift) + (idleW + (spec.physical ? spec.clutchBite : 0.34) * (redW - idleW)) * lift;
            engage *= launchHold || lineHeld ? 0 : smooth01((omega - 0.82 * bitePoint) / (0.55 * bitePoint));
            if (std::fabs(d) < 0.012 * redW && wg > idleW * 1.15 && bite > 0.9 && clutchPedal < 0.1) locked = true;
        }
        const double cap = powerShift && swapped ? shiftCap : peakTorque * 2.3 * engage * std::sqrt(engage);
        if (cap < 1e-6) { twist = shaftT = 0; return 0; }
        const double wn = 2 * PI * (3.6 + 0.9 * gear), K = spec.inertia * wn * wn, C = 2 * 0.24 * spec.inertia * wn;
        twist += d * DT;
        double Ts = K * twist + C * d;
        if (std::fabs(Ts) > cap) { Ts = Ts > 0 ? cap : -cap; twist = (Ts - C * d) / K; }
        shaftT = Ts;
        return Ts;
    }

    // Driven wheels and car are separate, joined by tyre grip, so the wheels can spin or lock.
    void stepCar(double drive) {
        const double m = spec.mass, mw = m * 0.05;
        slip = (wheel - vel) / std::max(1.5, std::max(wheel, vel));
        // Longitudinal load transfer (h/L ~ 0.20): accel loads the rear, braking unloads it.
        // Rear-wheel drive gains grip accelerating, front-wheel drive loses it, AWD keeps the total
        // (minus a little to tyre load sensitivity: a harder-loaded tyre gains grip less than in proportion).
        const double ls = clampd(accel / 9.81, -1.2, 1.2) * 0.20 * tune.suspension * tune.squat;
        const double rear = 1 - tune.distribution, front = tune.distribution;
        double dynGrip = spec.grip * (spec.drive == Drive::Rear ? 1 + ls * (0.5 + rear) : spec.drive == Drive::Front ? 1 - ls * (0.5 + front) : 1 - 0.25 * std::fabs(ls));
        dynGrip *= 1 - (1 - tune.wheelspin) * 0.25 * clampd(std::fabs(slip) * 2, 0, 1);
        if (web.mode) {
            const double spinning = clampd(std::fabs(slip) * 1.8, 0, 1) * clampd(pedal * 1.4, 0, 1);
            const double hot = std::max(0.0, web.heat - 0.72) / 0.28;
            const double tire = web.tire == 2 ? 1.28 : web.tire == 1 ? 1.13 : 1.0;
            const double cold = web.tire == 0 ? 0.83 + 0.17 * smooth01(web.heat / 0.35) : 0.72 + 0.28 * smooth01(web.heat / 0.35);
            const double surface = web.surface == 1 ? 0.57 : web.surface == 2 ? 1.10 : web.surface == 3 ? 0.98 : web.surface == 4 ? 0.62 : 1.0;
            const double wheelTarget = spec.drive == Drive::Rear && gear == 1 && pedal > 0.8 ? clampd((std::fabs(accel) - 4.5) / 7.0, 0, 0.65) : 0;
            web.weight += (clampd(accel / 9.81, -1, 1) - web.weight) * DT * 3.0;
            web.wheelie += (wheelTarget - web.wheelie) * DT * (wheelTarget > web.wheelie ? 3 : 7);
            web.heat = clampd(web.heat + DT * (spinning * (0.025 + 0.085 * clampd(std::fabs(wheel - vel) / 18.0, 0, 1)) - 0.006 * (0.25 + web.heat) * (1 - spinning * 0.6)), 0, 1);
            web.smoke = clampd(spinning * (0.2 + 0.8 * web.heat) * (web.tire == 2 ? 1.25 : 1), 0, 1);
            const double sideTarget = spinning > 0.35 && (web.surface == 1 || web.surface == 4) ? clampd((spinning - 0.35) * 1.5, 0, 1) : 0;
            web.sideways += (sideTarget - web.sideways) * DT * (sideTarget > web.sideways ? 1.5 : 5);
            if (pedal < 0.35) web.sideways *= 1 - DT * 3;
            dynGrip *= tire * cold * surface * (1 - hot * (web.tire == 2 ? 0.48 : 0.32)) * (1 - web.wheelie * 0.45) * (1 - web.sideways * 0.24) * (web.corner ? 0.92 : 1);
        }
        dynGrip = clampd(dynGrip, 0.15, 2.4);
        web.grip = dynGrip;
        tyreF = m * 9.81 * dynGrip * std::sin(1.5 * std::atan(8.5 * slip));
        double stop = brake * std::min(9.0, spec.grip * 10.5) * m;
        if (web.mode && web.rolling) stop *= 0.18;
        const double top = spec.vmax / 3.6, dragK = (spec.cdA > 0 ? 0.5 * 1.225 * spec.cdA : peakTorque * 0.85 * (spec.physical ? drivetrain(spec.gears) : gTop) / (top * top)) * tune.drag;
        const double before = vel;
        const double chute = web.mode && web.chute ? std::min(1.0, vel / 15.0) * 0.75 * m * 9.81 : 0;
        wheel += DT / mw * (drive - tyreF - 0.35 * stop * clampd(wheel * 8, 0, 1));
        vel   += DT / m * (tyreF - 0.65 * stop * clampd(vel * 8, 0, 1) - 0.12 * m * clampd(vel * 4, 0, 1) - dragK * dragScale * vel * vel - chute);
        if (web.mode && web.rolling && web.rollSpeed > 0) vel += (web.rollSpeed - vel) * DT * 2.0;
        if (wheel < 0) wheel = 0;
        if (vel < 0) vel = 0;
        if (lineHeld) wheel = vel = 0;
        accel += ((vel - before) / DT - accel) * DT * 12;                  // smoothed for the g-meter
    }

    // ---- valve train, block, starter, gears -----------------------------------------------
    void valveTicks(Cylinder& c, double a) {
        if (c.dead || web.budget < 2 || detail <= 0) return;
        const double prev = c.lastPh < 0 ? c.lastPh + 720 : c.lastPh;
        if (spec.kind != Kind::FourStroke) return;
        const double n = 0.25 + rpm() / spec.redline;
        if (prev < spec.ivc && a >= spec.ivc) tick += n * n * (0.7 + 0.5 * rng.uni());
        if (prev < spec.evc && a >= spec.evc && prev > 90) tick += n * n * (0.5 + 0.5 * rng.uni());
    }
    void stepMechanical(double knock, double& mech) {
        if ((locked || (spec.converter && gear > 0)) && !shifting) {   // driveline lash: torque snapping across zero (tip-in/out) winds through the backlash
            if ((prevShaftT < 0 && shaftT >= 0) || (prevShaftT > 0 && shaftT <= 0)) lashT = 0.22;
            if (lashT > 0) {
                lashT -= DT;
                if (std::fabs(shaftT) > 0.12 * peakTorque) { clunk = std::max(clunk, 4.5 + 9.0 * clampd(std::fabs(shaftT) / (0.5 * peakTorque), 0, 1)); if (web.mode) ++web.lash; lashT = 0; }
            }
        }
        prevShaftT = shaftT;
        const double k = knockHp.hp(knock) * 2.2e-4;
        if (detail <= 0) { mech = tick = clunk = 0; straightGears(mech); return; }
        clunk -= clunk * DT * 420;
        const double ex = k + tickLp.lp(tick * (0.6 + rng.bi())) * 2.0 + clunk * (0.7 + 0.6 * rng.bi());
        tick -= tick * DT * 2600;
        double y = res[0].run(ex) * 1.2 + res[1].run(ex) + res[2].run(ex) * 0.8;
        mech = mechLp.lp(y) * gMech * spec.mechLevel * detail;
        if (muteExtras) return;

        if (starter > 0 && !spec.flap) {                                    // starter motor pinion whine
            phStart += omega * 11.5 * DT; if (phStart > 2 * PI) phStart -= 2 * PI;
            const double s = std::sin(phStart * 1.0) + 0.6 * std::sin(phStart * 2 + 0.4) + 0.35 * std::sin(phStart * 5) + 0.25 * rng.bi();
            mech += s * 0.05 * clampd(omega / 20, 0, 1);
        }
        straightGears(mech);
    }
    void straightGears(double& mech) {
        if (muteExtras) return;
        if (spec.gearWhine >= 0.3 && gear > 0 && !spec.propeller) {         // straight-cut: every tooth lands at once
            auto turn = [](double& p, double by) { p += by; if (p > 2 * PI) p -= 2 * PI * std::floor(p / (2 * PI)); };
            turn(phGear, wheel * (spec.physical ? drivetrain(gear) : gTop) * (1.6 + 0.12 * gear) * 7.0 * DT);
            turn(phShaft, omega * 0.5 * DT); turn(phFinal, wheel * 125 * DT);
            const double load = clampd(std::fabs(shaftT) / peakTorque, 0, 1), slack = 1 - clampd(load * 12, 0, 1);
            gearLoad += (load - gearLoad) * DT * 30;
            const double wobble = 1 + 0.22 * std::sin(phShaft) + slack * 0.5 * std::sin(phShaft * 2);     // shafts never run true; unloaded teeth rattle in their lash
            const double coast = shaftT < 0 ? 1.0 : 0.0;                    // the back of the tooth sings an octave up
            const double s = std::sin(phGear) * (1 - 0.45 * coast) + (0.4 + 0.45 * coast) * std::sin(2 * phGear) + 0.18 * std::sin(3 * phGear);
            mech += (s * wobble + 0.45 * std::sin(phFinal)) * spec.gearWhine * (0.3 + gearLoad) * 0.055 * clampd(vel / 25, 0, 1);
        } else if (spec.gearWhine > 0 && gear > 0 && !spec.propeller) {
            phGear += wheel * (spec.physical ? drivetrain(gear) : gTop) * (1.6 + 0.12 * gear) * 7.0 * DT;
            if (phGear > 2 * PI) phGear -= 2 * PI * std::floor(phGear / (2 * PI));
            const double l = 0.3 + clampd(std::fabs(shaftT) / peakTorque, 0, 1);
            mech += (std::sin(phGear) + 0.4 * std::sin(2 * phGear)) * spec.gearWhine * l * 0.05 * clampd(vel / 25, 0, 1);
        }
    }
    double roadSound() {
        if (muteExtras || spec.propeller) return 0;
        const double n = rng.bi(), sp = vel / 40;
        double y = roadLp.lp(n) * 0.75 * std::min(1.3, sp) + windHp.hp(windLp.lp(n)) * 0.08 * std::min(sp * sp, 1.8);   // a whisper of tyres and air under the engine, never over it: uncapped speed-squared wind buried the engine under static
        // Tyres past their grip: scrub plus a wavering squeal.
        const double over = clampd((std::fabs(slip) - 0.16) * 4, 0, 1) * clampd(std::fabs(wheel - vel) / 2.0, 0, 1);
        sqEnv += (over - sqEnv) * DT * (over > sqEnv ? 25 : 12);
        if (sqEnv > 0.002 && (sqTick = (sqTick + 1) & 511) == 0) {              // rubber grabs and lets go: the squeal never holds one note
            sqWander += 0.25 * (rng.bi() - sqWander);
            const double pitch = 1 + 0.22 * sqWander - 0.16 * clampd(std::fabs(slip) - 0.3, 0, 1);
            sq1.bandpass(840 * pitch, 16, SR); sq2.bandpass(1290 * pitch, 12, SR);
        }
        if (sqEnv > 0.002) y += sqEnv * ((sq1.run(n) * 17.0 + sq2.run(n) * 9.0) * spec.squeal + scrubLp.lp(n) * 1.3);
        return y;
    }

    // ---- turbo, blow-off valve, supercharger, propeller ----------------------------------------
    double blowerSound() {
        if (muteExtras || spec.blown == Blown::None) return 0;
        wob += 0.0006 * (rng.bi() - wob);
        double y = 0;
        if (spec.blown == Blown::Turbo) {
            if (turboTune != tune.turboSize) { turboTune = tune.turboSize; turboBig = clampd(turboEach * turboTune, 0.45, 2.8); turboPitch = std::pow(turboBig, -0.85); turboAir = std::sqrt(turboBig); }
            const double rps = (250 + 2150 * turbo) * turboPitch;                 // small wheels spin fast and whistle, big ones moan
            phTurbo += rps * (1 + 0.05 * wob) * DT; phTurbo -= std::floor(phTurbo);
            const double lvl = std::pow(turbo, 1.6) * (0.35 + 0.65 * thr);
            y += (std::sin(2 * PI * phTurbo) * 0.55 + 0.30 * std::sin(4 * PI * phTurbo)) * lvl * 0.075 * spec.whistle;
            y += whLp.lp(rng.bi()) * lvl * turbo * 0.008 * spec.whistle * turboAir;  // compressor rush: a big wheel moves more air
            if (bovT > 0) {
                bovT -= DT;
                double nz = bovLp.lp(rng.bi()); nz = bovHp.hp(nz);
                if (spec.bov == Valve::BlowOff) {
                    const double t = 0.55 - bovT;
                    y += nz * bovAmp * std::exp(-t * 8.5) * (1 - std::exp(-t * 220)) * 0.95;
                } else if (spec.bov == Valve::Recirc) {
                    const double t = 0.95 - bovT;
                    y += nz * bovAmp * std::exp(-t * 12) * (1 - std::exp(-t * 120)) * 0.12;
                } else {                                                            // compressor surge: "stu-tu-tu"
                    const double t = 0.95 - bovT;
                    // Air slams back through the wheel: small turbos chatter fast, big ones chop slowly.
                    bovPhase += (30 - 17 * t) * chopRate / turboAir * DT;
                    if (bovPhase >= 1) { bovPhase -= 1; chopRate = 1 + 0.14 * rng.bi(); chopAmp = 0.8 + 0.4 * rng.uni(); surge.bandpass((620 + 520 * bovAmp * (1 - t)) / turboAir, 2.2, SR); }
                    const double chop = std::exp(-bovPhase * 5.5) * (1 - std::exp(-bovPhase * 60)) * chopAmp;
                    y += (nz * 0.95 + surge.run(nz) * 3.0) * bovAmp * chop * std::exp(-t * 2.2) * 1.15;
                    y += std::sin(2 * PI * phTurbo * 0.5) * chop * bovAmp * std::exp(-t * 3) * 0.12;
                }
            }
        } else if (spec.blown == Blown::Centrifugal) {
            // Impeller at 9.2x crank speed (Kawasaki H2): blade-pass whistle rises with revs.
            phBlower += omega / (2 * PI) * 9.2 * 6 * DT; phBlower -= std::floor(phBlower);
            const double p = 2 * PI * phBlower;
            const double lvl = clampd(boost / std::max(spec.boostBar * 1e5, 1.0), 0, 1) * (0.3 + 0.7 * thr);
            y += (std::sin(p) + 0.45 * std::sin(2 * p + 0.6) + 0.2 * std::sin(3 * p + 1.7)) * lvl * 0.09 * spec.whistle;
            y += whLp.lp(rng.bi()) * lvl * 0.01 * spec.whistle;
        } else {
            // Meshing rotors: pitch locked to the crank, loudness follows boost.
            phBlower += omega / (2 * PI) * 2.15 * 6 * (1 + 0.004 * wob) * DT; phBlower -= std::floor(phBlower);
            const double p = 2 * PI * phBlower;
            const double lvl = (0.10 + 0.9 * boost / (spec.boostBar * 1e5)) * clampd(rpm() / spec.redline * 1.5, 0, 1);
            y += (std::sin(p) + 0.55 * std::sin(2 * p + 0.7) + 0.32 * std::sin(3 * p + 1.9) + 0.15 * std::sin(4 * p)) * lvl * 0.13 * spec.whistle
               * (1 + 0.16 * std::sin(p / 6) + 0.10 * std::sin(p / 3 + 1.1));             // no two lobes seal alike: a growl under the whine
        }
        return y;
    }
    double propSound() {
        if (muteExtras) return 0;
        const double n = rpm() / spec.redline;
        phProp += omega / (2 * PI) * spec.propGear * spec.propBlades * DT;
        if (phProp >= 1) { phProp -= std::floor(phProp); wob = 0.18 * rng.bi(); }
        const double w = 0.11 - 0.05 * clampd(n, 0, 1);                              // sharper near sonic tips
        const double x = (phProp - 0.5) / w, bump = -x * std::exp(-0.5 * x * x);
        const double swish = propHp.hp(propLp.lp(rng.bi())) * (0.35 + 1.4 * std::exp(-0.5 * x * x));
        return (bump * (1 + wob) + swish * 1.6) * std::pow(clampd(n, 0, 1.1), 2.1) * spec.propLevel * 1.3;
    }
};

// =============================================================================
//  5. THE ENGINES       (add your own at the end of the list)
// =============================================================================

// Evenly or unevenly spaced firing: angles in crank degrees, one bank index per cylinder.
static std::vector<CylSpec> layout(const std::vector<double>& deg, const std::vector<int>& bank,
                                   const std::vector<double>& headerLen) {
    std::vector<CylSpec> v;
    for (size_t i = 0; i < deg.size(); ++i)
        v.push_back({deg[i], bank[i % bank.size()], headerLen[i % headerLen.size()], -1});
    return v;
}
static std::vector<double> even(int n, double cycle = 720) {
    std::vector<double> d;
    for (int i = 0; i < n; ++i) d.push_back(i * cycle / n);
    return d;
}
static std::vector<double> parseRatios(const char* text) {
    std::vector<double> out; if (!text) return out;
    while (*text) { char* end = nullptr; const double v = std::strtod(text, &end); if (end == text) break; if (v > 0) out.push_back(v); text = end; if (*text == ',') ++text; }
    return out;
}
static void makeCurve(EngineSpec& s) {
    s.torqueCurve.clear(); if (s.torqueNm <= 0 || s.powerRpm <= s.torqueRpm || s.redline < s.powerRpm) return;
    const double atPower = std::min(s.torqueNm, s.powerHp * 745.7 / (2 * PI * s.powerRpm / 60));
    const double first = std::min(s.idle, s.torqueRpm * 0.5), limit = s.redline == s.powerRpm;
    const double fourth = limit ? s.torqueRpm + (s.powerRpm - s.torqueRpm) * 0.75 : s.powerRpm;
    s.torqueCurve = {{first, s.torqueNm * (s.diesel ? 0.55 : 0.40)}, {s.torqueRpm * 0.60, s.torqueNm * 0.83},
                     {s.torqueRpm, s.torqueNm}, {fourth, limit ? s.torqueNm + (atPower - s.torqueNm) * 0.75 : atPower},
                     {s.redline, limit ? atPower : s.torqueNm * 0.74}};
}
// A turbine in the exhaust soaks up the sharp edge of every pulse. Used when the donor exhaust had none.
static void addTurbine(EngineSpec& s) {
    if (s.exhaust.empty()) return;
    s.exhaust[0].lossHz = std::min(s.exhaust[0].lossHz, 4200.0); s.exhaust[0].gain *= 0.93; s.steep *= 0.85;
}
// What each kind of build changes beyond its numbers.
static void purpose(EngineSpec& s, const TunedCar& t) {
    s.work = t.work; s.cdA = s.mass < 450 ? 0.35 : t.category == CarTrack ? 0.95 : t.category == CarDrag ? 0.62 : 0.74;            // big wings drag
    s.gearWhine = s.gearbox == Gearbox::Sequential && s.mass > 800 ? 0.9 : t.category == CarDrag ? 0.5 : s.gearWhine;  // straight-cut gears
    if (t.category == CarDrift)    { s.inertia *= 0.75; s.crackle = std::max(s.crackle, 0.7); s.limiterHz = 14; s.squeal = 1.2; }
    if (t.category == CarTrack)    { s.inertia *= 0.70; s.inLevel *= 1.15; }
    if (t.category == CarRally)    { s.inertia *= 0.75; s.squeal = 0; s.bov = Valve::Flutter; s.crackle = 1; s.antilag = 0.9; }   // gravel does not squeal
    if (t.category == CarDrag)     { s.crackle = std::max(s.crackle, 0.6); s.burnVar = std::max(s.burnVar, 0.06); }
    if (t.category == CarScreamer) {                                                                               // cams, trumpets, a light crank
        s.inertia *= 0.65; s.inLevel *= 1.4; s.evc += 8; s.ivo -= 8; s.idle *= 1.35; s.burnVar *= 1.4; s.crackle = std::max(s.crackle, 0.55);
        s.powerRpm = s.redline * 0.93; s.torqueRpm = s.redline * 0.72;
    }
    if (s.engineCode.empty()) s.engineCode = std::strstr(t.name, "Quattro") ? "2.1 five 20V" : std::strstr(t.name, "Yaris") ? "1.6 three WRC" : std::strstr(t.name, "HEMI") ? "426 HEMI" : "custom";
    if (s.firingOrder.empty()) s.firingOrder = s.cyl.size() == 5 ? "1-2-4-5-3" : s.cyl.size() == 3 ? "1-2-3" : "1-8-4-3-6-5-7-2";
}
static EngineSpec tunedSpec(EngineSpec s, const TunedCar& t) {
    const auto baseFinals = s.finalRatios; const double baseFinal = s.finalDrive, baseTransfer = s.transfer; const bool baseIncluded = s.transferIncluded;
    s.name = t.name; s.mass = t.mass; s.grip = t.grip; s.drive = static_cast<Drive>(t.drive); s.physical = true;
    s.powerHp = t.hp; s.powerRpm = std::min(s.redline * 0.94, s.powerRpm + (s.diesel ? 150 : 400)); s.torqueNm = t.tq; s.torqueRpm = std::min(s.powerRpm * 0.82, s.torqueRpm + (s.diesel ? 150 : 350)); s.torqueScale = 1;
    s.finalDrive = t.final; s.finalRatios = std::fabs(t.final - baseFinal) < 0.001 ? baseFinals : std::vector<double>{}; s.transfer = std::fabs(t.final - baseFinal) < 0.001 ? baseTransfer : 1; s.transferIncluded = std::fabs(t.final - baseFinal) < 0.001 ? baseIncluded : false; s.tire = t.tire; s.ratios = parseRatios(t.ratios); s.gears = static_cast<int>(s.ratios.size()); s.gearboxCode = t.gearbox; s.gearbox = static_cast<Gearbox>(t.gearboxType); s.converter = t.gearboxType == CarAuto; s.converterStall = t.gearboxType == CarAuto ? (s.diesel ? 1800 : 2400) : 0; s.shiftTime = t.shift; s.spool = t.spool > 0 ? t.spool : 0.8; s.shiftUp = 0.96; s.shiftDown = 0.65;
    const bool hadTurbo = s.blown == Blown::Turbo;
    s.blown = t.base == -32 || std::strstr(t.name, "ProCharged") ? Blown::Centrifugal : (std::strstr(t.name, "Whipple") || std::strstr(t.name, "SC J") || std::strstr(t.name, "E85 Pulley") || std::strstr(t.name, "Demon") ? Blown::Roots : Blown::Turbo);
    if (std::strstr(t.name, "Blown")) s.blown = Blown::Roots;
    if (t.boost <= 0) s.blown = Blown::None;
    s.boostBar = t.boost; s.bov = s.blown == Blown::Turbo ? Valve::BlowOff : Valve::None; s.whistle = s.blown == Blown::Turbo ? 1.2 : 1.35;
    s.launchCtl = t.two > 0; s.launchTarget = t.two; s.antilag = t.als; s.crackle = t.als > 0 ? std::max(s.crackle, 0.8) : s.crackle; s.limitStyle = t.limit == 1 ? Limit::Fuel : Limit::Spark; s.limiterHz = 18; s.limiterDuty = 0.65; s.limiterDrop = 0.023;
    const char* limiter = std::strchr(t.limiter, '/'); const double limitRpm = limiter ? std::strtod(limiter + 1, nullptr) : 0; s.limiterRpm = limitRpm > 0 ? limitRpm : s.redline;
    s.redline = s.limiterRpm; s.powerRpm = std::min(s.redline * 0.94, s.powerRpm); s.induction = t.fuelName; s.exhaustCharacter = t.exhaust; s.blurb = t.note;
    if (std::strstr(t.name, "K20") || std::strstr(t.name, "K24")) { s.engineCode = std::strstr(t.name, "K24") ? "K24A2" : "K20A2"; if (std::strstr(t.name, "K24")) { s.litres = 2.354; s.bore = 87; s.stroke = 99; } else { s.litres = 1.998; s.bore = 86; s.stroke = 86; } }
    if (std::strstr(t.name, "J32")) { s.engineCode = "J32A2"; s.litres = 3.210; s.bore = 89; s.stroke = 86; }
    if (std::strstr(t.name, "J35")) { s.engineCode = "J35Z2"; s.litres = 3.471; s.bore = 89; s.stroke = 93; }
    if (std::strstr(t.name, "AWD K") || std::strstr(t.name, "AWD Drag")) { s.engineCode = "K20A / K24 AWD swap"; s.litres = std::strstr(t.name, "AWD Drag") ? 2.354 : 1.998; s.bore = std::strstr(t.name, "AWD Drag") ? 87 : 86; s.stroke = std::strstr(t.name, "AWD Drag") ? 99 : 86; }
    if (std::strstr(t.name, "20B")) { s.engineCode = "20B"; s.litres = 1.962; s.firingOrder = "1-2-3"; }
    if (std::strstr(t.name, "4-Rotor")) { s.engineCode = "26B"; s.litres = 2.616; s.firingOrder = "1-3-2-4"; }
    if (std::strstr(t.name, "compound")) s.engineCode = "6.7 compound diesel";
    if (std::strstr(t.name, "Foxbody") || std::strstr(t.name, "No-Prep")) s.engineCode = "LM7 5.3 LS swap";
    if (std::strstr(t.name, "Coyote")) s.engineCode = "Coyote 5.0";
    if (std::strstr(t.name, "Whipple")) s.engineCode = "Trinity 5.8";
    if (std::strstr(t.name, "Hellcat") || std::strstr(t.name, "Demon")) s.engineCode = "HEMI 6.2";
    if (std::strstr(t.name, "GT-R") || std::strstr(t.name, "GTR")) s.engineCode = "RB26DETT";
    if (std::strstr(t.name, "Viper")) s.engineCode = "V10 8.4";
    if (std::strstr(t.name, "STI")) s.engineCode = "EJ207";
    if (std::strstr(t.name, "Silvia")) s.engineCode = "SR20DET";
    if (std::strstr(t.name, "Huracan")) s.engineCode = "L539";
    if (std::strstr(t.name, "R8")) s.engineCode = "BUJ / CTYA";
    if (s.bore > 0 && s.stroke > 0) s.boreStroke = s.bore / s.stroke;
    if (t.fuel == 1) s.modern = true;
    for (auto& p : s.exhaust) { p.len *= t.pipe; p.dia *= t.diameter; }
    for (auto& c : s.cyl) c.headerLen *= t.pipe;
    if (s.blown == Blown::Turbo && !hadTurbo) addTurbine(s);
    if (t.category >= CarDrift) purpose(s, t);
    makeCurve(s); return s;
}
static int stockTemplate(const StockCar& c) {
    switch (c.shape) {
        case I4: return std::strstr(c.code, "Hayabusa") ? 13 : std::strstr(c.code, "4G63") ? (std::strstr(c.code, "MIVEC") ? 106 : 105) : (c.induction == CarTurbo ? 72 : (std::strstr(c.code, "F20C") ? 23 : (std::strstr(c.code, "B16") ? 82 : (std::strstr(c.code, "K20") ? 99 : 9))));
        case I6: return std::strstr(c.code, "RB26") ? 22 : (std::strstr(c.code, "2JZ") || std::strstr(c.code, "1JZ") ? 21 : (std::strstr(c.code, "S54") || std::strstr(c.code, "S50") ? 35 : (c.category == CarDiesel ? 40 : (c.induction == CarTurbo ? 7 : 35))));
        case V6: return std::strstr(c.code, "C30") || std::strstr(c.code, "C32") ? 45 : (std::strstr(c.code, "VG30") ? 94 : (std::strstr(c.code, "VQ") ? 109 : (std::strstr(c.code, "APB") || std::strstr(c.code, "ASJ") ? 93 : 44)));
        case GmV8: return std::strstr(c.code, "LS1") ? 108 : (std::strstr(c.code, "LT4") || std::strstr(c.code, "LT5") || std::strstr(c.code, "LSA") ? 63 : 30);
        case FordV8: return std::strstr(c.code, "Terminator") ? 62 : (std::strstr(c.code, "Trinity") ? 61 : 31);
        case HemiV8: return 32; case AmgV8: return 33; case BmwV8: return std::strstr(c.code, "S65") ? 34 : 0;
        case V8: return c.category == CarDiesel ? 41 : (std::strstr(c.code, "Predator") ? 60 : (std::strstr(c.code, "M840T") || std::strstr(c.code, "M838T") ? 2 : (c.induction == CarTurbo ? 78 : 0)));
        case FlatV8: return std::strstr(c.code, "Voodoo") ? 31 : std::strstr(c.code, "LT6") || std::strstr(c.code, "LT7") ? 64 : 2;
        case V10: return 3; case OddV10: return std::strstr(c.code, "S85") ? 67 : (std::strstr(c.code, "BUJ") || std::strstr(c.code, "CTYA") ? 104 : 103); case V12: return 4;
        case Boxer4: return 10; case Boxer6: return c.induction == CarTurbo ? (std::strstr(c.code, "930") || std::strstr(c.code, "M30") || std::strstr(c.code, "M64") ? 6 : 48) : 47;
        case Rotary2: return c.induction == CarTurbo ? 28 : 11; case Rotary3: return 29; case Rotary4: return 29; case I5: return 8; case I3: return 59;
    }
    return 0;
}
// Which bank each firing belongs to, read from the car's own firing order. This is what
// separates a cross-plane burble from a flat-plane scream.
static std::vector<int> firingBanks(const StockCar& c) {
    std::vector<int> out;
    const std::vector<double> order = [&] { std::string t = c.firing; for (char& ch : t) if (ch == '-') ch = ','; return parseRatios(t.c_str()); }();
    const int n = static_cast<int>(order.size()); if (n == 0 || c.firing[0] < '0' || c.firing[1] != '-') return {0, 1};       // published only as side to side
    const bool single = c.shape == I3 || c.shape == I4 || c.shape == I5 || c.shape == I6 || c.shape == Boxer4;
    // GM, Chrysler and the Navistar diesels number odd cylinders down one side; Ford and the Europeans count along each bank.
    const bool oddEven = c.shape == GmV8 || c.shape == HemiV8 || std::strncmp(c.firing, "1-2-", 4) == 0 || std::strncmp(c.firing, "1-4-3-8", 7) == 0
                      || std::strncmp(c.firing, "1-6-5-4", 7) == 0 || std::strncmp(c.firing, "1-10-", 5) == 0;
    for (int j = 0; j < n; ++j) {
        const int cyl = static_cast<int>(order[j]);
        out.push_back(single ? 0 : std::strstr(c.code, "S63") ? j % 2 : oddEven ? (cyl + 1) % 2 : cyl > n / 2);   // S63: cross-bank manifolds even out the pulses
    }
    return out;
}
static void applyStock(EngineSpec& s, const StockCar& c) {
    s.name = c.name; s.engineCode = c.code; s.firingOrder = c.firing; s.blurb = c.note; s.physical = true; s.modern = c.category != CarDiesel || (std::strstr(c.code, "12V") == nullptr && std::strstr(c.code, "7.3") == nullptr);
    s.litres = c.litres; s.bore = c.bore; s.stroke = c.stroke; s.compression = c.compression; s.idle = c.idle; s.redline = c.red;
    s.powerHp = c.hp; s.powerRpm = c.hpR; s.torqueNm = c.tq; s.torqueRpm = c.tqR; s.torqueScale = 1;
    if (c.bore > 0 && c.stroke > 0) s.boreStroke = c.bore / c.stroke;
    s.mass = c.mass; s.grip = c.grip; s.drive = static_cast<Drive>(c.drive); s.tire = c.tire; s.finalDrive = c.final; s.finalRatios.clear(); s.transfer = 1; s.transferIncluded = false;
    s.ratios = parseRatios(c.ratios); s.gears = static_cast<int>(s.ratios.size()); s.gearboxCode = c.gearbox; s.gearbox = static_cast<Gearbox>(c.gearboxType); s.converter = c.gearboxType == CarAuto;
    s.shiftTime = c.gearboxType == CarDct ? 0.09 : c.gearboxType == CarSequential ? 0.075 : c.gearboxType == CarAuto ? 0.26 : 0.23;
    s.converterStall = c.gearboxType == CarAuto ? (c.category == CarDiesel ? 1800 : 2200) : 0; s.clutchBite = 0.34; s.shiftUp = 0.96; s.shiftDown = 0.65; s.shiftCooldown = 0.30;
    s.limiterRpm = c.red; s.limiterHz = c.category == CarDiesel ? 8 : 16; s.limiterDuty = 0.65; s.limiterDrop = 0.022; s.limitStyle = c.induction == CarTurbo || c.induction == CarRoots || c.category == CarDiesel ? Limit::Fuel : Limit::Spark;
    s.launchCtl = c.gearboxType != CarManual; s.launchTarget = c.gearboxType == CarAuto ? 2400 : 3500; s.launchAt = 0.42;
    const bool hadTurbo = s.blown == Blown::Turbo;
    s.blown = static_cast<Blown>(c.induction); s.boostBar = c.boost; s.spool = c.spool > 0 ? c.spool : 0.8; s.whistle = c.induction == CarTurbo ? 1.1 : c.induction == CarRoots ? 1.3 : 1.0;
    s.bov = c.induction == CarTurbo ? (c.shape == Boxer4 ? Valve::Flutter : (std::strstr(c.code, "VQ") ? Valve::None : Valve::Recirc)) : Valve::None;
    s.induction = c.induction == CarTurbo ? (std::strstr(c.note, "twin") || std::strstr(c.note, "Twin") ? "twin turbo; intercooler" : "single turbo; intercooler") : c.induction == CarRoots ? "supercharged; Roots / twin-screw" : c.induction == CarCentrifugal ? "centrifugal supercharger" : "naturally aspirated";
    s.exhaustCharacter = c.note; s.diesel = c.category == CarDiesel; s.antilag = 0; s.crackle = c.category == CarDiesel ? 0 : (c.induction == CarTurbo ? 0.55 : c.shape == FlatV8 || c.shape == OddV10 ? 0.65 : 0.35);
    s.rattle = c.category == CarDiesel ? 0.8 : 0.4; s.drone = c.category == CarDiesel ? 0.6 : 0.3; s.gearWhine = c.gearboxType == CarSequential ? 0.65 : 0.08;
    s.inertia = c.category == CarDiesel ? 0.42 : c.shape == Rotary2 || c.shape == Rotary3 || c.shape == Rotary4 ? 0.11 : c.shape == I4 ? 0.12 : c.shape == I6 || c.shape == V6 ? 0.20 : c.shape == V8 || c.shape == GmV8 || c.shape == FordV8 || c.shape == HemiV8 || c.shape == AmgV8 ? 0.32 : 0.23;
    s.burnVar = c.shape == Boxer4 ? 0.065 : c.category == CarDiesel ? 0.08 : 0.045;
    s.vtecAt = std::strstr(c.code, "K20") || std::strstr(c.code, "B16") || std::strstr(c.code, "B18") || std::strstr(c.code, "H22") || std::strstr(c.code, "F20C") ? 5800 : 0;
    if (std::strstr(c.code, "K20C1")) s.vtecAt = 0;                                                       // exhaust side only, for spool
    s.vvt = std::strstr(c.code, "VVT") || std::strstr(c.code, "VANOS") || std::strstr(c.code, "VVEL") ? 28 : (c.shape == Boxer6 ? 18 : 0);
    const int n = c.shape == I3 ? 3 : c.shape == I4 ? 4 : c.shape == I6 || c.shape == V6 || c.shape == Boxer6 ? 6 : c.shape == V8 || c.shape == GmV8 || c.shape == FordV8 || c.shape == BmwV8 || c.shape == AmgV8 || c.shape == HemiV8 || c.shape == FlatV8 ? 8 : c.shape == V10 || c.shape == OddV10 ? 10 : c.shape == V12 ? 12 : c.shape == I5 ? 5 : c.shape == Boxer4 ? 4 : 0;
    if (n) {
        std::vector<double> degrees = even(n); if (c.shape == OddV10) degrees = {0,54,144,198,288,342,432,486,576,630};
        if (std::strstr(c.code, "M80")) for (int j = 1; j < n; j += 2) degrees[j] -= 4;                 // 68 degree block: 68, 76, 68...
        std::vector<int> banks = firingBanks(c); std::vector<double> headers;
        const bool equal = c.shape == FlatV8 || c.shape == V10 || c.shape == OddV10 || c.shape == V12 || std::strstr(c.code, "M838T") || std::strstr(c.code, "M840T")
                        || std::strstr(c.code, "S65") || (c.shape == Boxer4 && std::strstr(c.note, "twin-scroll"));       // tuned-length manifolds
        for (int j = 0; j < n; ++j)
            headers.push_back(equal ? 0.60 + (j * 3 % 5) * 0.004 : c.shape == Boxer4 ? (j < 2 ? 0.50 + j * 0.08 : 1.35 + (j - 2) * 0.13)
                              : 0.42 + ((j + 1) % 4) * 0.065 + (c.shape == I5 ? (j % 2) * 0.08 : 0));
        s.cyl = layout(degrees, banks, headers); s.kind = Kind::FourStroke;
    } else {
        const int rotors = c.shape == Rotary2 ? 2 : c.shape == Rotary3 ? 3 : 4; const double phase = rotors == 2 ? 180 : rotors == 3 ? 120 : 90;
        s.cyl.clear(); s.kind = Kind::Rotary; const int four[] = {0, 180, 90, 270}; for (int r = 0; r < rotors; ++r) for (int f = 0; f < 3; ++f) s.cyl.push_back({(rotors == 4 ? four[r] : r * phase) + f * 360.0, 0, 0.56 + r * 0.035, r});
        std::sort(s.cyl.begin(), s.cyl.end(), [](const CylSpec& a, const CylSpec& b) { return a.header < b.header; });
        s.burnDur = 66; s.breath = 1.08; s.headerDia = 0.052;
    }
    if (c.shape == Boxer4) { s.crossAfter = -1; s.crossMix = 0; }
    if (c.shape == Boxer6) { s.crossAfter = 0; s.crossMix = 0.22; }
    if (c.shape == I5) { s.steep = 1.25; s.exNoise = 1.3; }
    if (c.shape == FlatV8) { s.steep = 1.2; s.exNoise = 1.25; }
    if (c.shape == OddV10) { s.steep = 1.3; s.exNoise = 1.4; }
    if (c.category == CarDiesel) { s.steep = 0.85; s.exNoise = 0.9; s.bov = Valve::None; }
    if (c.gearboxType == CarDct && std::strstr(c.code, "L539")) { s.finalRatios = {4.89,3.94,3.94,4.89,4.89,3.94,3.94}; s.transfer = 1.06; s.transferIncluded = true; }
    if (c.gearboxType == CarDct && std::strstr(c.code, "BUJ")) s.finalRatios = {4.458,3.588,3.588,4.458,4.458,3.588,3.588};
    if (std::strstr(c.code, "CJX")) s.finalRatios = {4.77,4.77,4.77,4.77,3.44,3.44};
    if (s.blown == Blown::Turbo && !hadTurbo) addTurbine(s);
    if (std::strstr(c.code, "26B")) s.firingOrder = "1-3-2-4";
    if (std::strstr(c.code, "R26B")) { s.exhaust = {{1.1, 0.080, 14000, 0.99}, {0.5, 0.076, 14000, 0.99}}; s.steep = 1.3; s.breath = 1.3; s.inertia = 0.09; s.crackle = 0.9; s.gearWhine = 0.6; s.inLevel = 0.7; }   // no muffler
    if (std::strstr(c.code, "EcoBoost RS")) s.finalRatios = {4.063,4.063,4.063,4.063,2.955,2.955};
    if (std::strstr(c.code, "Hayabusa")) { s.inertia = 0.034; s.burnVar = 0.03; s.crackle = 0.4; s.steep = 1.1; s.drone = 0; }
    s.cdA = c.cdA; s.work = c.work; makeCurve(s);
}

static std::vector<EngineSpec> makeEngines() {
    std::vector<EngineSpec> list;
    auto add = [&](const std::string& name, const std::string& blurb, const std::function<void(EngineSpec&)>& f) {
        EngineSpec s; s.name = name; s.blurb = blurb; f(s); list.push_back(s);
    };

    add("Muscle V8", "6.2 L cross-plane, X-pipe, street mufflers", [](EngineSpec& s) {
        // Firing order 1-8-4-3-6-5-7-2: each bank fires unevenly, and that is the burble.
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.62, 0.78, 0.55, 0.85, 0.70, 0.60, 0.90, 0.66});
        s.litres = 6.2; s.boreStroke = 1.12; s.idle = 680; s.redline = 6600; s.inertia = 0.38;
        s.evo = 118; s.evc = 384; s.ivo = 338; s.ivc = 598; s.burnVar = 0.05;
        s.headerDia = 0.046;
        s.exhaust = {{1.3, 0.070, 8000, 0.97}, {0.9, 0.068, 7000, 0.97}, {0.50, 0.150, 2600, 0.93}, {0.75, 0.066, 7000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.45; s.crackle = 0.35; s.steep = 0.9;
        s.mass = 1700; s.vmax = 285; s.gears = 6; s.inLevel = 0.37; s.deact = true;   // AFM-style deactivation
        s.grip = 0.80;
        s.shiftTime = 0.28;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5759; s.exNoise = 1.28; s.ductLen = 0.43; s.mechLevel = 0.19;
    });

    add("Supercharged V8", "6.6 L drag car, open headers, Roots blower", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.75, 0.80, 0.70, 0.85, 0.78, 0.72, 0.88, 0.76});
        s.litres = 6.6; s.boreStroke = 1.15; s.compression = 8.8; s.idle = 950; s.redline = 7200; s.inertia = 0.42;
        s.evo = 108; s.evc = 392; s.ivo = 328; s.ivc = 604; s.burnVar = 0.09;
        s.headerDia = 0.052;
        s.exhaust = {{0.90, 0.092, 9500, 0.99}, {0.50, 0.092, 9500, 0.99}};
        s.steep = 1.18; s.exNoise = 1.26; s.crackle = 0.55;
        s.blown = Blown::Roots; s.boostBar = 0.8; s.inLevel = 0.61; s.whistle = 1.3;
        s.mass = 1450; s.vmax = 300; s.gears = 4; s.spread = 2.9; s.shiftTime = 0.18;
        s.grip = 1.30;                             // drag slicks
        s.converter = true;
        s.gearbox = Gearbox::Auto;
        s.airHz = 5108; s.ductLen = 0.43; s.mechLevel = 0.20;
    });

    add("Flat-plane V8", "4.5 L exotic, 9000 rpm scream", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1}, {0.620, 0.624, 0.628, 0.618, 0.622, 0.630, 0.625, 0.619});
        s.litres = 4.5; s.boreStroke = 1.16; s.compression = 12.3; s.idle = 950; s.redline = 9000; s.inertia = 0.17;
        s.breath = 1.2; s.evo = 122; s.evc = 380; s.ivo = 340; s.ivc = 600;
        s.headerDia = 0.044;
        s.exhaust = {{0.85, 0.064, 11000, 0.98}, {0.30, 0.115, 5500, 0.95}, {0.45, 0.058, 11000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.25; s.steep = 1.15; s.crackle = 0.45;
        s.runnerLen = 0.24; s.inLevel = 0.64; s.mass = 1450; s.vmax = 325; s.gears = 7; s.shiftTime = 0.08;
        s.grip = 0.95; s.pedalTime = 0.16;
        s.gearbox = Gearbox::DCT;
        s.airHz = 7500; s.exNoise = 2.02; s.ductLen = 0.24; s.mechLevel = 0.25;
    });

    add("Exotic V10", "5.2 L, even-firing, two five-cylinder banks", [](EngineSpec& s) {
        s.cyl = layout(even(10), {0, 1}, {0.600, 0.606, 0.612, 0.597, 0.609, 0.603, 0.598, 0.614, 0.607, 0.601});
        s.litres = 5.2; s.boreStroke = 0.91; s.compression = 12.5; s.idle = 900; s.redline = 8700; s.inertia = 0.19;
        s.breath = 1.2; s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 600;
        s.headerDia = 0.042;
        s.exhaust = {{1.0, 0.066, 10000, 0.98}, {0.35, 0.125, 4500, 0.94}, {0.5, 0.060, 10000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.35; s.steep = 1.1; s.crackle = 0.6;
        s.inLevel = 0.63; s.mass = 1500; s.vmax = 325; s.gears = 7; s.shiftTime = 0.08;
        s.grip = 1.15; s.drive = Drive::All; s.pedalTime = 0.16;   // all-wheel drive
        s.gearbox = Gearbox::DCT;
        s.airHz = 7500; s.exNoise = 1.85; s.ductLen = 0.20; s.mechLevel = 0.25;
    });

    add("Grand Tourer V12", "6.5 L, silky, six cylinders per side", [](EngineSpec& s) {
        s.cyl = layout(even(12), {0, 1}, {0.575, 0.580, 0.586, 0.572, 0.588, 0.581, 0.577, 0.585, 0.583, 0.574, 0.590, 0.579});
        s.litres = 6.5; s.boreStroke = 1.2; s.compression = 12; s.idle = 850; s.redline = 8500; s.inertia = 0.24;
        s.breath = 1.15; s.evo = 124; s.evc = 378; s.ivo = 344; s.ivc = 596;
        s.headerDia = 0.042;
        s.exhaust = {{1.1, 0.066, 10000, 0.98}, {0.40, 0.130, 4500, 0.94}, {0.55, 0.060, 10000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.2; s.steep = 1.1; s.crackle = 0.4;
        s.inLevel = 0.75; s.mass = 1600; s.vmax = 340; s.gears = 8; s.shiftTime = 0.3;
        s.grip = 0.95; s.pedalTime = 0.17;
        s.converter = true;
        s.gearbox = Gearbox::Auto;
        s.airHz = 7500; s.exNoise = 1.96; s.ductLen = 0.20; s.mechLevel = 0.29;
    });

    add("Grand Prix V10", "3.0 L race engine, 18,500 rpm", [](EngineSpec& s) {
        s.cyl = layout(even(10), {0, 1}, {0.420, 0.421, 0.422, 0.419, 0.420, 0.422, 0.421, 0.419, 0.422, 0.420});
        s.litres = 3.0; s.boreStroke = 2.3; s.compression = 13; s.rodRatio = 2.6; s.idle = 4200; s.redline = 18500; s.inertia = 0.036;
        s.breath = 1.35; s.evo = 112; s.evc = 396; s.ivo = 324; s.ivc = 612; s.burnVar = 0.05; s.burnDur = 60; s.friction = 1.7;
        s.headerDia = 0.050;
        s.exhaust = {{0.22, 0.074, 18000, 0.99}, {0.18, 0.078, 18000, 0.99}};
        s.steep = 1.4; s.exNoise = 2.00; s.crackle = 0.5; s.runnerLen = 0.13; s.plenum = 9; s.ductLen = 0.22;
        s.inLevel = 0.59; s.mechLevel = 0.19; s.gearWhine = 0.9; s.mass = 620; s.vmax = 350; s.gears = 7; s.spread = 3.1; s.shiftTime = 0.045;
        s.block = {{1400, 2900, 5200}};
        s.grip = 1.60; s.pedalTime = 0.12;
        s.gearbox = Gearbox::Sequential;
        s.airHz = 7500;
    });

    add("Air-cooled Flat-six", "3.6 L sports car, raspy, fan and valve clatter", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.40, 0.44, 0.52, 0.42, 0.47, 0.50});
        s.litres = 3.6; s.boreStroke = 1.31; s.compression = 11.3; s.idle = 850; s.redline = 7600; s.inertia = 0.15;
        s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 596; s.burnVar = 0.045;
        s.headerDia = 0.044;
        s.exhaust = {{0.55, 0.060, 9000, 0.97}, {0.32, 0.130, 3600, 0.93}, {0.35, 0.062, 9000, 0.97}};
        s.crossAfter = 1; s.crossMix = 0.6; s.steep = 1.1; s.crackle = 0.4;
        s.inLevel = 0.61; s.mechLevel = 0.32; s.mass = 1370; s.vmax = 300; s.gears = 6; s.shiftTime = 0.25;
        s.block = {{1100, 2400, 4300}};
        s.grip = 1.00;                             // engine over the driven wheels
        s.gearbox = Gearbox::Manual;
        s.airHz = 5701; s.exNoise = 1.12; s.ductLen = 0.30;
    });

    add("Turbo Straight-six", "3.0 L big single turbo, blow-off valve", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.45, 0.42, 0.50, 0.44, 0.52, 0.47});
        s.litres = 3.0; s.boreStroke = 1.0; s.compression = 8.8; s.idle = 820; s.redline = 7800; s.inertia = 0.2;
        s.headerDia = 0.044;
        s.exhaust = {{0.18, 0.055, 3500, 0.82}, {1.8, 0.089, 7000, 0.97}, {0.45, 0.170, 3000, 0.94}, {0.55, 0.089, 8000, 0.97}};
        s.steep = 1.0; s.crackle = 0.7; s.exNoise = 1.26;
        s.blown = Blown::Turbo; s.boostBar = 1.4; s.spool = 1.35; s.bov = Valve::BlowOff; s.whistle = 1.2;
        s.inLevel = 0.53; s.mass = 1550; s.vmax = 300; s.gears = 6;
        s.grip = 0.85;
        s.shiftTime = 0.28;
        s.gearbox = Gearbox::Manual;
        s.airHz = 6239; s.ductLen = 0.33; s.mechLevel = 0.19;
    });

    add("Rally Five-cylinder", "2.2 L turbo, offbeat warble, flutter, bangs", [](EngineSpec& s) {
        s.cyl = layout(even(5), {0}, {0.40, 0.52, 0.46, 0.58, 0.43});
        s.litres = 2.2; s.boreStroke = 0.94; s.compression = 8.0; s.idle = 1050; s.redline = 8000; s.inertia = 0.11;
        s.evo = 116; s.evc = 386; s.ivo = 334; s.ivc = 600; s.burnVar = 0.07;
        s.headerDia = 0.044;
        s.exhaust = {{0.16, 0.055, 5000, 0.86}, {1.7, 0.080, 10000, 0.98}, {0.5, 0.076, 10000, 0.98}};
        s.steep = 1.25; s.crackle = 1.0; s.exNoise = 1.91;
        s.blown = Blown::Turbo; s.boostBar = 1.5; s.spool = 1.2; s.bov = Valve::Flutter; s.whistle = 1.2; s.antilag = 0.8;
        s.inLevel = 0.76; s.gearWhine = 0.7; s.mass = 1150; s.vmax = 220; s.gears = 5; s.spread = 3.6; s.shiftTime = 0.22;
        s.grip = 0.95; s.squeal = 0.2; s.pedalTime = 0.14;
        s.gearbox = Gearbox::Manual;
        s.airHz = 7500; s.ductLen = 0.24; s.mechLevel = 0.29;
    });

    add("Hot Hatch Four", "2.0 L naturally aspirated, 8400 rpm", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.60, 0.64, 0.62, 0.66});
        s.litres = 2.0; s.boreStroke = 1.0; s.compression = 11.5; s.idle = 850; s.redline = 8400; s.inertia = 0.105;
        s.breath = 1.15; s.evo = 124; s.evc = 378; s.ivo = 344; s.ivc = 598;
        s.headerDia = 0.042;
        s.exhaust = {{1.9, 0.060, 8000, 0.97}, {0.45, 0.150, 3000, 0.93}, {0.40, 0.056, 8000, 0.97}};
        s.steep = 1.0; s.crackle = 0.3; s.inLevel = 0.56; s.mass = 1250; s.vmax = 235; s.gears = 6;
        s.grip = 0.65; s.drive = Drive::Front;       // front-wheel drive
        s.shiftTime = 0.25;
        s.gearbox = Gearbox::Manual;
        s.airHz = 4357; s.exNoise = 0.81; s.ductLen = 0.59; s.mechLevel = 0.14;
    });

    add("Boxer Four Turbo", "2.5 L, unequal headers, that off-beat rumble", [](EngineSpec& s) {
        // One side's pulses travel almost a metre further before they reach the collector.
        s.cyl = layout(even(4), {0}, {0.50, 0.58, 1.35, 1.48});
        s.litres = 2.5; s.boreStroke = 1.26; s.compression = 8.4; s.idle = 780; s.redline = 6900; s.inertia = 0.165;
        s.burnVar = 0.06; s.headerDia = 0.044;
        s.exhaust = {{0.22, 0.055, 3500, 0.88}, {1.9, 0.076, 6500, 0.97}, {0.45, 0.165, 2600, 0.94}, {0.45, 0.076, 7000, 0.97}};
        s.steep = 0.9; s.crackle = 0.6;
        s.blown = Blown::Turbo; s.boostBar = 1.0; s.spool = 0.9; s.bov = Valve::BlowOff;
        s.inLevel = 0.45; s.mass = 1450; s.vmax = 250; s.gears = 6;
        s.grip = 1.05; s.drive = Drive::All;        // all-wheel drive
        s.shiftTime = 0.25;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5718; s.exNoise = 1.14; s.ductLen = 0.38; s.mechLevel = 0.21;
    });

    add("Twin-rotor Rotary", "1.3 L peripheral port, brapping idle", [](EngineSpec& s) {
        s.kind = Kind::Rotary;
        // Two rotors, three faces each. All faces of a rotor share one exhaust port.
        for (int r = 0; r < 2; ++r) for (int f = 0; f < 3; ++f)
            s.cyl.push_back({r * 180.0 + f * 360.0, 0, r ? 0.62 : 0.56, r});
        std::sort(s.cyl.begin(), s.cyl.end(), [](const CylSpec& a, const CylSpec& b) { return a.header < b.header; });
        s.litres = 1.3; s.compression = 9.4; s.idle = 1150; s.redline = 9200; s.inertia = 0.105; s.breath = 1.1;
        s.evo = 112; s.evc = 380; s.ivo = 338; s.ivc = 592; s.burnVar = 0.06; s.burnDur = 66;
        s.headerDia = 0.050;
        s.exhaust = {{1.7, 0.070, 11000, 0.98}, {0.35, 0.120, 6000, 0.95}, {0.35, 0.070, 11000, 0.98}};
        s.steep = 1.4; s.crackle = 0.8; s.exNoise = 1.21; s.inLevel = 0.57; s.mechLevel = 0.10;
        s.mass = 1200; s.vmax = 260; s.gears = 5; s.spread = 3.6;
        s.grip = 0.85; s.pedalTime = 0.16;
        s.shiftTime = 0.28;
        s.gearbox = Gearbox::Manual;
        s.airHz = 7153; s.ductLen = 0.36;
    });

    add("Cruiser V-twin", "1.8 L, 45 degree, uneven potato-potato beat", [](EngineSpec& s) {
        // A shared crankpin gives firing gaps of 315 and 405 degrees.
        s.cyl = layout({0, 315}, {0, 0}, {0.45, 0.62});
        s.litres = 1.8; s.boreStroke = 0.9; s.compression = 9.6; s.idle = 780; s.redline = 5600; s.inertia = 0.18;
        s.evo = 116; s.evc = 388; s.ivo = 332; s.ivc = 604; s.burnVar = 0.09;
        s.headerDia = 0.046;
        s.exhaust = {{0.50, 0.050, 12000, 0.98}, {0.45, 0.070, 9000, 0.96}, {0.08, 0.054, 12000, 0.99}};
        s.steep = 1.4; s.exNoise = 0.75; s.crackle = 0.35; s.inLevel = 0.29; s.mechLevel = 0.16;
        s.runnerLen = 0.16; s.plenum = 0.7; s.mass = 400; s.vmax = 185; s.gears = 6; s.spread = 3.3;
        s.block = {{700, 1500, 3100}};
        s.grip = 0.85; s.squeal = 0.7;
        s.shiftTime = 0.35;
        s.gearbox = Gearbox::Manual;
        s.airHz = 3939; s.ductLen = 0.49;
    });

    add("Superbike Four", "1.0 L, 14,000 rpm, race can", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.480, 0.484, 0.478, 0.486});
        s.litres = 1.0; s.boreStroke = 1.55; s.compression = 13; s.rodRatio = 2.0; s.idle = 1300; s.redline = 14000; s.inertia = 0.023;
        s.breath = 1.3; s.evo = 118; s.evc = 386; s.ivo = 334; s.ivc = 606; s.friction = 1.4;
        s.headerDia = 0.036;
        s.exhaust = {{0.70, 0.052, 13000, 0.98}, {0.30, 0.085, 6500, 0.95}, {0.08, 0.052, 13000, 0.99}};
        s.steep = 1.25; s.crackle = 0.6; s.runnerLen = 0.15; s.plenum = 2.2; s.ductLen = 0.25;
        s.inLevel = 0.83; s.mass = 270; s.vmax = 299; s.gears = 6; s.spread = 2.6; s.shiftTime = 0.055;
        s.block = {{1300, 2700, 4800}};
        s.grip = 1.00; s.squeal = 0.7; s.pedalTime = 0.13;
        s.gearbox = Gearbox::Sequential;
        s.airHz = 7500; s.exNoise = 2.12; s.mechLevel = 0.27;
    });

    add("Two-stroke Dirt Bike", "200 cc single with an expansion chamber", [](EngineSpec& s) {
        s.kind = Kind::TwoStroke;
        s.cyl = layout({0}, {0}, {0.18});
        s.litres = 0.20; s.friction = 1.5; s.boreStroke = 0.92; s.compression = 8.5; s.idle = 1700; s.redline = 9200; s.inertia = 0.011;
        s.breath = 1.6; s.evo = 86; s.ivo = 116; s.burnVar = 0.10; s.burnDur = 46;
        s.headerDia = 0.040;
        // header, diffuser, belly, baffle cone, stinger, silencer
        s.exhaust = {{0.20, 0.052, 12000, 0.99}, {0.16, 0.078, 12000, 0.99}, {0.22, 0.110, 12000, 0.99},
                     {0.10, 0.060, 12000, 0.99}, {0.22, 0.026, 12000, 0.98}, {0.24, 0.036, 6500, 0.95}};
        s.steep = 1.2; s.crackle = 0.25; s.runnerLen = 0.12; s.plenum = 0.6; s.ductLen = 0.20;
        s.inLevel = 0.58; s.mechLevel = 0.29; s.mass = 180; s.vmax = 125; s.gears = 5; s.spread = 2.7; s.shiftTime = 0.09;
        s.block = {{1300, 2800, 5000}};
        s.grip = 0.60; s.squeal = 0; s.pedalTime = 0.12;
        s.gearbox = Gearbox::Sequential;
        s.airHz = 7500; s.exNoise = 2.08;
    });

    add("Semi-truck Diesel", "13 L turbo six, clatter and whistle", [](EngineSpec& s) {
        s.diesel = true;
        s.cyl = layout(even(6), {0}, {0.40, 0.45, 0.50, 0.42, 0.48, 0.52});
        s.litres = 13; s.boreStroke = 0.81; s.compression = 16.5; s.idle = 600; s.redline = 2150; s.inertia = 3.4;
        s.evo = 126; s.evc = 372; s.ivo = 348; s.ivc = 580; s.burnVar = 0.05; s.friction = 1.3;
        s.headerDia = 0.055;
        s.exhaust = {{0.25, 0.080, 2600, 0.85}, {2.2, 0.127, 5000, 0.97}, {0.9, 0.260, 2200, 0.93}, {1.6, 0.127, 5000, 0.97}};
        s.steep = 0.8; s.blown = Blown::Turbo; s.boostBar = 1.9; s.spool = 1.9; s.whistle = 1.8; s.plenum = 12;
        s.inLevel = 0.47; s.mechLevel = 0.55; s.mass = 17000; s.vmax = 105; s.gears = 12; s.spread = 7.5; s.shiftTime = 0.35;
        s.block = {{620, 1450, 2700}}; s.jake = true;   // compression-release brake
        s.grip = 0.35; s.pedalTime = 0.30;
        s.gearbox = Gearbox::Sequential;
        s.airHz = 7500; s.exNoise = 2.10; s.ductLen = 0.23;
    });

    add("Radial Aircraft", "30 L nine-cylinder and a big propeller", [](EngineSpec& s) {
        // Fires every second cylinder around the circle: 1-3-5-7-9-2-4-6-8.
        s.cyl = layout(even(9), {0}, {0.35, 0.48, 0.62, 0.75, 0.90, 0.42, 0.55, 0.70, 0.82});
        s.litres = 30; s.boreStroke = 0.89; s.compression = 6.7; s.idle = 520; s.redline = 2400; s.inertia = 11;
        s.evo = 112; s.evc = 390; s.ivo = 338; s.ivc = 600; s.burnVar = 0.13;
        s.headerDia = 0.072;
        s.exhaust = {{0.60, 0.120, 9000, 0.98}, {0.40, 0.120, 9000, 0.98}};
        s.steep = 1.1; s.crackle = 0.3; s.exNoise = 0.7; s.airHz = 3200; s.plenum = 14; s.runnerLen = 0.6;
        s.inLevel = 0.2; s.mechLevel = 0.22; s.propeller = true; s.propGear = 0.5625; s.propBlades = 3; s.propLevel = 0.75;
        s.block = {{520, 1200, 2400}};
        s.pedalTime = 0.9;                            // a big lever, moved with care
        s.gearbox = Gearbox::Manual;
    });

    add("Fighter-plane V12", "27 L supercharged, twelve open stub exhausts", [](EngineSpec& s) {
        // Every cylinder exhales through its own short stack: twelve separate "banks".
        s.cyl = layout(even(12), {0, 11, 4, 7, 2, 9, 5, 6, 1, 10, 3, 8}, {0.16});
        s.litres = 27; s.boreStroke = 0.9; s.compression = 6.0; s.idle = 600; s.redline = 3000; s.inertia = 8;
        s.evo = 114; s.evc = 384; s.ivo = 340; s.ivc = 598; s.burnVar = 0.10;
        s.headerDia = 0.062;
        s.exhaust = {{0.16, 0.066, 14000, 0.99}};
        s.steep = 1.3; s.crackle = 0.35; s.exNoise = 0.35; s.airHz = 1600; s.plenum = 14; s.runnerLen = 0.4;
        s.blown = Blown::Roots; s.boostBar = 0.6; s.whistle = 0.35;
        s.inLevel = 0.25; s.mechLevel = 0.20; s.propeller = true; s.propGear = 0.477; s.propBlades = 4; s.propLevel = 0.5;
        s.block = {{600, 1300, 2600}};
        s.pedalTime = 0.8;
        s.gearbox = Gearbox::Manual;
    });

    add("Fart Engine", "100 cc natural gas single, one loose valve, no muffler", [](EngineSpec& s) {
        s.kind = Kind::TwoStroke;
        s.cyl = layout({0}, {0}, {0.05});
        s.litres = 0.10; s.compression = 7; s.idle = 1500; s.redline = 8000; s.inertia = 0.006; s.friction = 1.5;
        s.breath = 1.6; s.evo = 86; s.ivo = 116; s.burnVar = 0.25; s.burnDur = 60; s.flap = true;
        s.headerDia = 0.040;
        s.exhaust = {{0.10, 0.034, 2600, 0.90}, {0.05, 0.045, 2600, 0.90}};
        s.crackle = 0.4;
        s.runnerLen = 0.12; s.plenum = 0.6; s.ductLen = 0.25; s.inLevel = 0.22; s.mechLevel = 0.10;
        s.mass = 80; s.vmax = 40; s.gears = 3; s.spread = 3.4; s.shiftTime = 0.15; s.grip = 0.70; s.squeal = 0; s.pedalTime = 0.10;
        s.gearbox = Gearbox::Manual;
        s.airHz = 6558; s.exNoise = 1.73;
    });

    add("1.9 TDI", "1.9 L pump-injector diesel, clatter and early boost", [](EngineSpec& s) {
        s.diesel = true;
        s.cyl = layout(even(4), {0}, {0.24, 0.20, 0.21, 0.25});    // fires 1-3-4-2 into a short log manifold
        s.litres = 1.9; s.boreStroke = 0.83; s.compression = 19; s.idle = 900; s.redline = 4700; s.inertia = 0.15;
        s.breath = 0.85; s.evo = 128; s.evc = 372; s.ivo = 348; s.ivc = 578; s.burnVar = 0.05;
        s.headerDia = 0.036;
        s.exhaust = {{0.15, 0.045, 2800, 0.84}, {1.9, 0.055, 5500, 0.97}, {0.50, 0.160, 2400, 0.93}, {0.60, 0.054, 6000, 0.97}};
        s.steep = 0.8; s.blown = Blown::Turbo; s.boostBar = 1.2; s.spool = 0.75; s.whistle = 1.4;
        s.inLevel = 0.27; s.mechLevel = 0.49;
        s.mass = 1350; s.vmax = 255; s.gears = 6; s.spread = 5.6; s.shiftTime = 0.28;    // long gears: tops out near 200 km/h
        s.block = {{800, 1750, 3300}};
        s.grip = 0.65; s.drive = Drive::Front;       // front-wheel drive
        s.gearbox = Gearbox::Manual;
        s.airHz = 3541; s.exNoise = 0.71; s.ductLen = 0.59;
    });


    add("Ferrari 360 V8", "3.6 L flat-plane, five valves, gated six-speed", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1}, {0.55, 0.58, 0.56, 0.60, 0.57, 0.59, 0.55, 0.58});
        s.litres = 3.6; s.boreStroke = 1.08; s.compression = 11.2; s.idle = 1000; s.redline = 8500; s.inertia = 0.14;
        s.breath = 1.15; s.evo = 124; s.evc = 378; s.ivo = 346; s.ivc = 594; s.burnVar = 0.04; s.vvt = 12;
        s.headerDia = 0.042;
        s.exhaust = {{0.75, 0.060, 10000, 0.98}, {0.35, 0.115, 5000, 0.95}, {0.45, 0.058, 10000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.3; s.steep = 1.15; s.crackle = 0.5;
        s.inLevel = 0.47; s.mass = 1390; s.vmax = 295; s.gears = 6; s.shiftTime = 0.28; s.pedalTime = 0.18;
        s.ratios = {3.29, 2.16, 1.61, 1.27, 1.03, 0.85};
        s.grip = 0.95; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5010; s.exNoise = 1.43; s.ductLen = 0.40; s.mechLevel = 0.21;
    });

    add("2JZ-GTE Turbo", "3.0 L sequential twins, cast-iron six", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.38, 0.42, 0.46, 0.40, 0.48, 0.44});
        s.litres = 3.0; s.boreStroke = 1.0; s.compression = 8.5; s.idle = 800; s.redline = 6800; s.inertia = 0.21;
        s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 596; s.burnVar = 0.04; s.vvt = 14;
        s.headerDia = 0.044;
        s.exhaust = {{0.16, 0.050, 3500, 0.84}, {1.6, 0.076, 8000, 0.97}, {0.45, 0.150, 3000, 0.94}, {0.55, 0.076, 8000, 0.97}};
        s.steep = 1.0; s.crackle = 0.5; s.exNoise = 1.14;
        s.blown = Blown::Turbo; s.boostBar = 0.85; s.spool = 1.15; s.bov = Valve::BlowOff; s.whistle = 1.1;
        s.inLevel = 0.51; s.mass = 1510; s.vmax = 280; s.gears = 6; s.grip = 0.90; s.cdA = 0.63;
        s.ratios = {3.27, 2.05, 1.43, 1.00, 0.79, 0.64};
        s.limitStyle = Limit::Fuel;
        s.shiftTime = 0.25;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5471; s.ductLen = 0.35; s.mechLevel = 0.23;
    });

    add("RB26DETT", "2.6 L parallel twins, six throttle bodies, AWD", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.42, 0.45, 0.48, 0.44, 0.50, 0.46});
        s.litres = 2.6; s.boreStroke = 1.17; s.compression = 8.5; s.idle = 800; s.redline = 8000; s.inertia = 0.18;
        s.breath = 1.1; s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 596; s.burnVar = 0.04;
        s.headerDia = 0.044;
        s.exhaust = {{0.15, 0.048, 3500, 0.84}, {1.5, 0.070, 7500, 0.97}, {0.40, 0.140, 3000, 0.94}, {0.50, 0.070, 7500, 0.97}};
        s.steep = 1.05; s.crackle = 0.45; s.exNoise = 1.05;
        s.blown = Blown::Turbo; s.boostBar = 0.7; s.spool = 0.95; s.bov = Valve::BlowOff; s.whistle = 1.2;
        s.inLevel = 0.64; s.mechLevel = 0.31; s.mass = 1560; s.vmax = 265; s.gears = 6;
        s.grip = 1.25; s.drive = Drive::All; s.limitStyle = Limit::Fuel;
        s.shiftTime = 0.25;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5691; s.ductLen = 0.35;
    });

    add("Honda F20C", "2.0 L, VTEC at 6000, the 9000-rpm S2000 four", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.56, 0.62, 0.66, 0.60});
        s.litres = 2.0; s.boreStroke = 1.04; s.compression = 11.0; s.idle = 850; s.redline = 8800; s.inertia = 0.11;
        s.breath = 1.2; s.evo = 122; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.035; s.vtecAt = 6000;
        s.headerDia = 0.042;
        s.exhaust = {{1.35, 0.056, 9000, 0.98}, {0.35, 0.130, 4000, 0.94}, {0.40, 0.054, 9000, 0.98}};
        s.steep = 1.1; s.crackle = 0.35; s.inLevel = 0.51;
        s.mass = 1260; s.vmax = 242; s.gears = 6; s.grip = 0.95; s.pedalTime = 0.15;
        s.ratios = {3.209, 2.095, 1.535, 1.147, 0.972, 0.771};
        s.limitStyle = Limit::Fuel;
        s.shiftTime = 0.25;
        s.gearbox = Gearbox::Manual;
        s.airHz = 4347; s.exNoise = 0.75; s.ductLen = 0.57; s.mechLevel = 0.13;
    });

    add("Yamaha R1 CP4", "1.0 L crossplane four, 270-180-90-180 firing", [](EngineSpec& s) {
        // Gaps of 270, 180, 90 and 180 degrees: that uneven rhythm is the crossplane sound.
        s.cyl = layout({0, 270, 450, 540}, {0}, {0.50, 0.54, 0.48, 0.52});
        s.litres = 1.0; s.boreStroke = 1.49; s.compression = 13; s.rodRatio = 2.0; s.idle = 1350; s.redline = 14000; s.inertia = 0.024;
        s.breath = 1.3; s.evo = 118; s.evc = 388; s.ivo = 334; s.ivc = 606; s.friction = 1.5;
        s.headerDia = 0.036;
        s.exhaust = {{0.65, 0.052, 13000, 0.98}, {0.28, 0.082, 6500, 0.95}, {0.08, 0.052, 13000, 0.99}};
        s.steep = 1.3; s.crackle = 0.7; s.runnerLen = 0.15; s.plenum = 2.0; s.ductLen = 0.22;
        s.inLevel = 0.93; s.mass = 206; s.vmax = 299; s.gears = 6; s.spread = 2.6; s.shiftTime = 0.055;
        s.block = {{1400, 2900, 5200}};
        s.grip = 1.05; s.squeal = 0.7; s.pedalTime = 0.13;
        s.gearbox = Gearbox::Sequential;
        s.airHz = 7500; s.exNoise = 1.96; s.mechLevel = 0.25;
    });

    add("Triumph 765 Triple", "765 cc inline-three, 12,400 rpm", [](EngineSpec& s) {
        s.cyl = layout(even(3), {0}, {0.46, 0.50, 0.48});
        s.litres = 0.765; s.boreStroke = 1.45; s.compression = 13.25; s.idle = 1200; s.redline = 12400; s.inertia = 0.018;
        s.breath = 1.28; s.evo = 120; s.evc = 386; s.ivo = 336; s.ivc = 604; s.friction = 1.4;
        s.headerDia = 0.038;
        s.exhaust = {{0.60, 0.050, 12000, 0.98}, {0.30, 0.080, 6000, 0.95}, {0.08, 0.050, 12000, 0.99}};
        s.steep = 1.25; s.crackle = 0.6; s.runnerLen = 0.16; s.plenum = 1.8; s.ductLen = 0.23;
        s.inLevel = 0.89; s.mass = 166; s.vmax = 225; s.gears = 6; s.spread = 2.7; s.shiftTime = 0.06;
        s.block = {{1200, 2500, 4600}};
        s.grip = 1.00; s.squeal = 0.7; s.pedalTime = 0.13;
        s.gearbox = Gearbox::Sequential;
        s.airHz = 7500; s.exNoise = 1.81; s.mechLevel = 0.29;
    });

    add("Aprilia RSV4", "1.1 L 65-degree V4, 11,000 rpm", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0, 1}, {0.48, 0.52, 0.50, 0.54});
        s.litres = 1.1; s.boreStroke = 1.55; s.compression = 13.6; s.idle = 1400; s.redline = 11000; s.inertia = 0.030;
        s.breath = 1.28; s.evo = 116; s.evc = 390; s.ivo = 332; s.ivc = 608; s.friction = 1.45;
        s.headerDia = 0.040;
        s.exhaust = {{0.70, 0.054, 13000, 0.98}, {0.25, 0.085, 6500, 0.95}, {0.08, 0.054, 13000, 0.99}};
        s.steep = 1.3; s.crackle = 0.7; s.runnerLen = 0.15; s.plenum = 2.2; s.ductLen = 0.24;
        s.inLevel = 0.88; s.mass = 202; s.vmax = 280; s.gears = 6; s.spread = 2.7; s.shiftTime = 0.06;
        s.block = {{1300, 2700, 4800}};
        s.grip = 1.05; s.squeal = 0.7; s.pedalTime = 0.13;
        s.gearbox = Gearbox::Sequential;
        s.airHz = 7500; s.exNoise = 1.81; s.mechLevel = 0.25;
    });

    add("Kawasaki H2 SC", "1.0 L, gear-driven centrifugal supercharger", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.50, 0.53, 0.51, 0.54});
        s.litres = 1.0; s.boreStroke = 1.38; s.compression = 8.5; s.idle = 1400; s.redline = 14000; s.inertia = 0.028;
        s.breath = 1.25; s.evo = 118; s.evc = 388; s.ivo = 334; s.ivc = 604; s.friction = 1.5;
        s.headerDia = 0.040;
        s.exhaust = {{0.70, 0.055, 13000, 0.98}, {0.30, 0.090, 6500, 0.95}, {0.10, 0.055, 13000, 0.99}};
        s.steep = 1.3; s.crackle = 0.5; s.runnerLen = 0.14; s.plenum = 3.0; s.ductLen = 0.24;
        s.blown = Blown::Centrifugal; s.boostBar = 1.4; s.whistle = 1.5; s.inLevel = 0.89;
        s.mass = 238; s.vmax = 299; s.gears = 6; s.spread = 2.7; s.shiftTime = 0.055;
        s.block = {{1400, 3000, 5400}};
        s.grip = 1.10; s.squeal = 0.7; s.pedalTime = 0.13; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Sequential;
        s.airHz = 7500; s.exNoise = 2.05; s.mechLevel = 0.25;
    });

    add("13B-REW Turbo", "1.3 L sequential-twin rotary, RX-7 FD", [](EngineSpec& s) {
        s.kind = Kind::Rotary;
        for (int r = 0; r < 2; ++r) for (int f = 0; f < 3; ++f)
            s.cyl.push_back({r * 180.0 + f * 360.0, 0, r ? 0.62 : 0.56, r});
        std::sort(s.cyl.begin(), s.cyl.end(), [](const CylSpec& a, const CylSpec& b) { return a.header < b.header; });
        s.litres = 1.3; s.compression = 9.0; s.idle = 1250; s.redline = 8500; s.inertia = 0.10; s.breath = 1.05;
        s.evo = 118; s.evc = 380; s.ivo = 340; s.ivc = 594; s.burnVar = 0.05; s.burnDur = 68;
        s.headerDia = 0.050;
        s.exhaust = {{0.18, 0.050, 5000, 0.90}, {1.6, 0.070, 10000, 0.98}, {0.40, 0.130, 5500, 0.95}, {0.40, 0.070, 10000, 0.98}};
        s.steep = 1.4; s.crackle = 1.0; s.exNoise = 1.27;
        s.blown = Blown::Turbo; s.boostBar = 0.85; s.spool = 1.25; s.whistle = 1.2;
        s.inLevel = 0.59; s.mechLevel = 0.13;
        s.mass = 1280; s.vmax = 250; s.gears = 5; s.spread = 3.8;
        s.grip = 0.85; s.pedalTime = 0.16; s.limitStyle = Limit::Fuel;
        s.shiftTime = 0.28;
        s.gearbox = Gearbox::Manual;
        s.airHz = 7131; s.ductLen = 0.37;
    });

    add("20B Three-rotor", "2.0 L triple rotary, Cosmo elegance", [](EngineSpec& s) {
        s.kind = Kind::Rotary;
        for (int r = 0; r < 3; ++r) for (int f = 0; f < 3; ++f)
            s.cyl.push_back({r * 180.0 + f * 360.0, 0, 0.56 + 0.03 * r, r});
        std::sort(s.cyl.begin(), s.cyl.end(), [](const CylSpec& a, const CylSpec& b) { return a.header < b.header; });
        s.litres = 2.0; s.compression = 9.0; s.idle = 950; s.redline = 8000; s.inertia = 0.13; s.breath = 1.1;
        s.evo = 120; s.evc = 378; s.ivo = 342; s.ivc = 596; s.burnVar = 0.05; s.burnDur = 66;
        s.headerDia = 0.052;
        s.exhaust = {{1.5, 0.066, 10000, 0.98}, {0.35, 0.120, 5500, 0.95}, {0.40, 0.066, 10000, 0.98}};
        s.steep = 1.35; s.crackle = 0.7; s.exNoise = 1.30;
        s.blown = Blown::Turbo; s.boostBar = 0.7; s.spool = 1.4; s.whistle = 1.0;
        s.inLevel = 0.53; s.mechLevel = 0.12;
        s.mass = 1600; s.vmax = 235; s.gears = 4; s.spread = 3.4;
        s.grip = 0.85; s.pedalTime = 0.18; s.limitStyle = Limit::Fuel;
        s.shiftTime = 0.32;
        s.converter = true;
        s.gearbox = Gearbox::Auto;
        s.airHz = 7113; s.ductLen = 0.39;
    });

    add("LS7 Corvette V8", "7.0 L dry-sump small-block, hand-built", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.68, 0.82, 0.72, 0.90, 0.76, 0.70, 0.86, 0.80});
        s.litres = 7.0; s.boreStroke = 1.15; s.compression = 11; s.idle = 750; s.redline = 7100; s.inertia = 0.36;
        s.breath = 1.1; s.evo = 118; s.evc = 384; s.ivo = 338; s.ivc = 600; s.burnVar = 0.04;
        s.headerDia = 0.050;
        s.exhaust = {{1.4, 0.064, 9000, 0.97}, {0.30, 0.140, 3500, 0.94}, {0.55, 0.060, 9000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.4; s.steep = 1.0; s.crackle = 0.4;
        s.inLevel = 0.40; s.mass = 1422; s.vmax = 318; s.gears = 6; s.shiftTime = 0.25;
        s.grip = 1.05; s.pedalTime = 0.18; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5232; s.exNoise = 1.21; s.ductLen = 0.37; s.mechLevel = 0.18;
    });

    add("Coyote 5.0 V8", "5.0 L quad-cam, twin independent VVT", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.60, 0.74, 0.66, 0.80, 0.70, 0.63, 0.77, 0.69});
        s.litres = 5.0; s.boreStroke = 1.09; s.compression = 12; s.idle = 700; s.redline = 7500; s.inertia = 0.30;
        s.breath = 1.15; s.evo = 120; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.04; s.vvt = 28;
        s.headerDia = 0.046;
        s.exhaust = {{1.2, 0.062, 9000, 0.97}, {0.40, 0.130, 4000, 0.94}, {0.50, 0.058, 9000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.35; s.steep = 1.05; s.crackle = 0.45;
        s.inLevel = 0.47; s.mass = 1655; s.vmax = 250; s.gears = 6;
        s.grip = 0.90; s.pedalTime = 0.17; s.limitStyle = Limit::Fuel;
        s.shiftTime = 0.25;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5675; s.exNoise = 1.41; s.ductLen = 0.39; s.mechLevel = 0.22;
    });

    add("Hellcat HEMI SC", "6.2 L supercharged HEMI, eight-speed auto", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.62, 0.78, 0.68, 0.84, 0.73, 0.65, 0.81, 0.71});
        s.litres = 6.2; s.boreStroke = 1.14; s.compression = 9.5; s.idle = 650; s.redline = 6200; s.inertia = 0.40;
        s.breath = 1.05; s.evo = 116; s.evc = 386; s.ivo = 334; s.ivc = 602; s.burnVar = 0.05; s.vvt = 20;
        s.headerDia = 0.050;
        s.exhaust = {{1.3, 0.070, 8000, 0.97}, {0.45, 0.155, 2800, 0.93}, {0.60, 0.066, 8000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.45; s.steep = 1.1; s.crackle = 0.55; s.exNoise = 2.12;
        s.blown = Blown::Roots; s.boostBar = 0.8; s.whistle = 1.5; s.inLevel = 0.95;
        s.deact = true;
        s.converter = true;
        s.launchCtl = true; s.launchAt = 0.38;
        s.mass = 2080; s.vmax = 327; s.gears = 8; s.spread = 5.2; s.shiftTime = 0.30;
        s.grip = 0.95; s.pedalTime = 0.20; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Auto;
        s.airHz = 7500; s.ductLen = 0.23; s.mechLevel = 0.26;
    });

    add("AMG 6.2 V8", "6.2 L hand-built, throttle blips on shifts", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.62, 0.76, 0.66, 0.82, 0.71, 0.64, 0.79, 0.70});
        s.litres = 6.2; s.boreStroke = 1.08; s.compression = 11.3; s.idle = 700; s.redline = 7200; s.inertia = 0.35;
        s.breath = 1.12; s.evo = 120; s.evc = 382; s.ivo = 340; s.ivc = 600; s.burnVar = 0.045;
        s.headerDia = 0.048;
        s.exhaust = {{1.2, 0.066, 9000, 0.97}, {0.35, 0.140, 3600, 0.94}, {0.50, 0.062, 9000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.4; s.steep = 1.15; s.crackle = 0.6;
        s.inLevel = 0.63; s.mass = 1775; s.vmax = 280; s.gears = 7; s.shiftTime = 0.09;
        s.grip = 1.00; s.pedalTime = 0.17; s.launchCtl = true; s.launchAt = 0.40; s.limitStyle = Limit::Soft;
        s.gearbox = Gearbox::DCT;
        s.airHz = 5299; s.exNoise = 1.23; s.ductLen = 0.43; s.mechLevel = 0.22;
    });

    add("BMW S65 V8", "4.0 L flat-plane, 8400 rpm, titanium rods", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1}, {0.58, 0.60, 0.56, 0.62, 0.59, 0.61, 0.57, 0.60});
        s.litres = 4.0; s.boreStroke = 1.22; s.compression = 12; s.idle = 950; s.redline = 8400; s.inertia = 0.17;
        s.breath = 1.18; s.evo = 124; s.evc = 380; s.ivo = 342; s.ivc = 600; s.burnVar = 0.04; s.vvt = 30;
        s.headerDia = 0.044;
        s.exhaust = {{0.90, 0.060, 11000, 0.98}, {0.30, 0.120, 5000, 0.95}, {0.45, 0.056, 11000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.3; s.steep = 1.15; s.crackle = 0.5;
        s.inLevel = 0.49; s.mass = 1655; s.vmax = 250; s.gears = 7; s.shiftTime = 0.08;
        s.grip = 1.00; s.pedalTime = 0.16; s.launchCtl = true; s.launchAt = 0.42; s.limitStyle = Limit::Soft;
        s.gearbox = Gearbox::DCT;
        s.airHz = 5804; s.exNoise = 1.34; s.ductLen = 0.47; s.mechLevel = 0.21;
    });

    add("BMW S54 Six", "3.2 L naturally aspirated, VANOS six", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.48, 0.52, 0.50, 0.54, 0.49, 0.53});
        s.litres = 3.2; s.boreStroke = 0.96; s.compression = 11.5; s.idle = 900; s.redline = 8000; s.inertia = 0.19;
        s.breath = 1.12; s.evo = 122; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.04; s.vvt = 24;
        s.headerDia = 0.044;
        s.exhaust = {{0.16, 0.052, 4000, 0.88}, {1.7, 0.076, 8000, 0.97}, {0.45, 0.150, 3200, 0.94}, {0.50, 0.076, 8000, 0.97}};
        s.steep = 1.05; s.crackle = 0.45;
        s.inLevel = 0.67; s.mechLevel = 0.27; s.mass = 1595; s.vmax = 250; s.gears = 6;
        s.grip = 0.95; s.limitStyle = Limit::Fuel;
        s.shiftTime = 0.25;
        s.gearbox = Gearbox::Manual;
        s.airHz = 6451; s.exNoise = 1.18; s.ductLen = 0.36;
    });

    add("BMW N54 Turbo", "3.0 L twin-turbo, direct injection, recirculating valves", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.44, 0.48, 0.46, 0.50, 0.45, 0.49});
        s.litres = 3.0; s.boreStroke = 0.94; s.compression = 10.2; s.idle = 700; s.redline = 7000; s.inertia = 0.20;
        s.breath = 1.05; s.evo = 124; s.evc = 378; s.ivo = 344; s.ivc = 596; s.burnVar = 0.04;
        s.headerDia = 0.044;
        s.exhaust = {{0.16, 0.052, 3800, 0.85}, {1.6, 0.080, 7500, 0.97}, {0.40, 0.155, 3000, 0.94}, {0.50, 0.080, 7500, 0.97}};
        s.steep = 1.05; s.crackle = 0.7;
        s.blown = Blown::Turbo; s.boostBar = 0.6; s.spool = 0.85; s.whistle = 1.1;
        s.inLevel = 0.49; s.mass = 1630; s.vmax = 250; s.gears = 6;
        s.grip = 0.90; s.limitStyle = Limit::Soft;
        s.shiftTime = 0.25;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5804; s.exNoise = 1.11; s.ductLen = 0.32; s.mechLevel = 0.23;
    });

    add("VW VR6", "2.8 L narrow-angle, one-side exhaust growl", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.35, 0.45, 0.55, 0.50, 0.42, 0.38});
        s.litres = 2.8; s.boreStroke = 0.90; s.compression = 10.8; s.idle = 750; s.redline = 6800; s.inertia = 0.16;
        s.breath = 1.0; s.evo = 124; s.evc = 378; s.ivo = 344; s.ivc = 594; s.burnVar = 0.05; s.vvt = 12;
        s.headerDia = 0.042;
        s.exhaust = {{1.1, 0.060, 8000, 0.97}, {0.40, 0.140, 3200, 0.94}, {0.45, 0.056, 8000, 0.97}};
        s.steep = 1.05; s.crackle = 0.5; s.inLevel = 0.39;
        s.mass = 1280; s.vmax = 235; s.gears = 5;
        s.grip = 0.65; s.drive = Drive::Front; s.limitStyle = Limit::Fuel;
        s.shiftTime = 0.28;
        s.gearbox = Gearbox::Manual;
        s.airHz = 4348; s.exNoise = 0.68; s.ductLen = 0.49; s.mechLevel = 0.14;
    });

    add("VW 2.0 TSI", "2.0 L direct-injection turbo, DSG shifts", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.20, 0.22, 0.21, 0.23});
        s.litres = 2.0; s.boreStroke = 0.89; s.compression = 9.6; s.idle = 800; s.redline = 6800; s.inertia = 0.12;
        s.breath = 1.05; s.evo = 126; s.evc = 376; s.ivo = 346; s.ivc = 592; s.burnVar = 0.04;
        s.headerDia = 0.040;
        s.exhaust = {{0.15, 0.050, 3200, 0.82}, {1.6, 0.065, 7000, 0.97}, {0.40, 0.150, 2800, 0.93}, {0.45, 0.065, 7000, 0.97}};
        s.steep = 1.0; s.crackle = 0.65;
        s.blown = Blown::Turbo; s.boostBar = 1.1; s.spool = 0.8; s.whistle = 1.0;
        s.inLevel = 0.58; s.mass = 1350; s.vmax = 250; s.gears = 6; s.shiftTime = 0.09;
        s.grip = 0.70; s.drive = Drive::Front; s.launchCtl = true; s.launchAt = 0.35; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::DCT;
        s.airHz = 5852; s.exNoise = 1.12; s.ductLen = 0.37; s.mechLevel = 0.21;
    });

    add("Ford Barra Turbo", "4.0 L big single turbo six, Aussie muscle", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.46, 0.50, 0.48, 0.52, 0.47, 0.51});
        s.litres = 4.0; s.boreStroke = 0.93; s.compression = 8.5; s.idle = 750; s.redline = 6500; s.inertia = 0.27;
        s.breath = 1.05; s.evo = 124; s.evc = 378; s.ivo = 344; s.ivc = 596; s.burnVar = 0.04;
        s.headerDia = 0.048;
        s.exhaust = {{0.20, 0.060, 3200, 0.82}, {1.8, 0.089, 7000, 0.97}, {0.50, 0.170, 2800, 0.94}, {0.60, 0.089, 7000, 0.97}};
        s.steep = 1.05; s.crackle = 0.5;
        s.blown = Blown::Turbo; s.boostBar = 0.9; s.spool = 1.5; s.bov = Valve::BlowOff; s.whistle = 1.3;
        s.inLevel = 0.55; s.mass = 1700; s.vmax = 250; s.gears = 6;
        s.grip = 0.95; s.limitStyle = Limit::Fuel;
        s.shiftTime = 0.28;
        s.gearbox = Gearbox::Manual;
        s.airHz = 6206; s.exNoise = 1.03; s.ductLen = 0.32; s.mechLevel = 0.19;
    });

    add("Cummins 5.9 Diesel", "5.9 L pickup six, exhaust brake bark", [](EngineSpec& s) {
        s.diesel = true;
        s.cyl = layout(even(6), {0}, {0.42, 0.46, 0.50, 0.44, 0.48, 0.52});
        s.litres = 5.9; s.boreStroke = 0.91; s.compression = 16.5; s.idle = 800; s.redline = 3200; s.inertia = 0.85;
        s.breath = 0.9; s.evo = 128; s.evc = 372; s.ivo = 348; s.ivc = 580; s.burnVar = 0.06; s.friction = 1.2;
        s.headerDia = 0.052;
        s.exhaust = {{0.30, 0.070, 2600, 0.85}, {2.0, 0.100, 5000, 0.97}, {0.70, 0.200, 2200, 0.93}, {1.2, 0.100, 5000, 0.97}};
        s.steep = 0.85;
        s.blown = Blown::Turbo; s.boostBar = 0.9; s.spool = 1.7; s.whistle = 1.5;
        s.jake = true; s.inLevel = 0.26; s.mechLevel = 0.55;
        s.mass = 2600; s.vmax = 165; s.gears = 5; s.spread = 4.5; s.shiftTime = 0.35;
        s.block = {{600, 1400, 2600}};
        s.grip = 0.55; s.pedalTime = 0.25; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 3251; s.exNoise = 0.67; s.ductLen = 0.57;
    });

    add("Power Stroke Diesel", "6.7 L V8 diesel, VGT turbo, crew cab", [](EngineSpec& s) {
        s.diesel = true;
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.40, 0.46, 0.44, 0.50, 0.42, 0.48, 0.45, 0.51});
        s.litres = 6.7; s.boreStroke = 0.92; s.compression = 16.3; s.idle = 650; s.redline = 3000; s.inertia = 1.10;
        s.breath = 0.95; s.evo = 128; s.evc = 374; s.ivo = 346; s.ivc = 582; s.burnVar = 0.05; s.friction = 1.25;
        s.headerDia = 0.050;
        s.exhaust = {{0.25, 0.075, 2600, 0.84}, {2.2, 0.110, 5000, 0.97}, {0.80, 0.240, 2200, 0.93}, {1.4, 0.110, 5000, 0.97}};
        s.steep = 0.85;
        s.blown = Blown::Turbo; s.boostBar = 2.0; s.spool = 1.8; s.whistle = 1.7;
        s.jake = true; s.converter = true;
        s.inLevel = 0.31; s.mechLevel = 0.55;
        s.mass = 3600; s.vmax = 180; s.gears = 6; s.spread = 4.8; s.shiftTime = 0.30;
        s.block = {{550, 1300, 2500}};
        s.grip = 0.50; s.pedalTime = 0.28; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Auto;
        s.airHz = 3118; s.exNoise = 0.75; s.ductLen = 0.54;
    });

    add("Chevy 350 V8", "5.7 L carburettor small-block, lopey cam", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.62, 0.80, 0.70, 0.88, 0.74, 0.66, 0.84, 0.78});
        s.litres = 5.7; s.boreStroke = 1.23; s.compression = 10.5; s.idle = 800; s.redline = 6000; s.inertia = 0.28;
        s.breath = 1.05; s.evo = 118; s.evc = 390; s.ivo = 330; s.ivc = 606; s.burnVar = 0.055;
        s.headerDia = 0.046;
        s.exhaust = {{1.5, 0.062, 8500, 0.97}, {0.45, 0.145, 3000, 0.93}, {0.50, 0.058, 8500, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.4; s.steep = 1.0; s.crackle = 0.25;
        s.inLevel = 0.53; s.mechLevel = 0.25;
        s.mass = 1500; s.vmax = 210; s.gears = 4; s.shiftTime = 0.30;
        s.grip = 0.85; s.pedalTime = 0.20;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5424; s.exNoise = 1.28; s.ductLen = 0.42;
    });

    add("Lexus 1UZ V8", "4.0 L quad-cam silk, automatic smoothness", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.54, 0.66, 0.60, 0.70, 0.62, 0.57, 0.68, 0.63});
        s.litres = 4.0; s.boreStroke = 1.06; s.compression = 10.4; s.idle = 650; s.redline = 6500; s.inertia = 0.28;
        s.breath = 1.05; s.evo = 126; s.evc = 376; s.ivo = 346; s.ivc = 594; s.burnVar = 0.03; s.vvt = 12;
        s.headerDia = 0.042;
        s.exhaust = {{1.2, 0.060, 7000, 0.97}, {0.50, 0.150, 2600, 0.93}, {0.60, 0.056, 7000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.45; s.steep = 0.9; s.crackle = 0.15;
        s.converter = true;
        s.inLevel = 0.58; s.mechLevel = 0.13;
        s.mass = 1750; s.vmax = 250; s.gears = 4; s.spread = 3.2; s.shiftTime = 0.35;
        s.grip = 0.85; s.limitStyle = Limit::Soft;
        s.gearbox = Gearbox::Auto;
        s.airHz = 4985; s.exNoise = 1.47; s.ductLen = 0.38;
    });

    add("Nissan VQ35 V6", "3.5 L 60-degree V6, variable intake cam", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.44, 0.48, 0.46, 0.50, 0.45, 0.49});
        s.litres = 3.5; s.boreStroke = 1.17; s.compression = 10.3; s.idle = 750; s.redline = 7000; s.inertia = 0.17;
        s.breath = 1.1; s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.04; s.vvt = 28;
        s.headerDia = 0.044;
        s.exhaust = {{0.55, 0.055, 9000, 0.97}, {0.35, 0.125, 4000, 0.94}, {0.40, 0.052, 9000, 0.97}};
        s.crossAfter = 1; s.crossMix = 0.4; s.steep = 1.05; s.crackle = 0.4;
        s.inLevel = 0.62; s.mass = 1450; s.vmax = 250; s.gears = 6;
        s.grip = 0.95; s.limitStyle = Limit::Soft;
        s.shiftTime = 0.25;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5232; s.exNoise = 1.23; s.ductLen = 0.32; s.mechLevel = 0.18;
    });

    add("Honda NSX V6", "3.2 L VTEC V6, titanium rods, 8000 rpm", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.42, 0.46, 0.44, 0.48, 0.43, 0.47});
        s.litres = 3.2; s.boreStroke = 1.41; s.compression = 10.2; s.idle = 900; s.redline = 8000; s.inertia = 0.14;
        s.breath = 1.15; s.evo = 122; s.evc = 382; s.ivo = 340; s.ivc = 600; s.burnVar = 0.04; s.vtecAt = 5800;
        s.headerDia = 0.042;
        s.exhaust = {{0.60, 0.056, 9500, 0.97}, {0.30, 0.115, 4200, 0.94}, {0.40, 0.052, 9500, 0.97}};
        s.crossAfter = 1; s.crossMix = 0.4; s.steep = 1.1; s.crackle = 0.35;
        s.inLevel = 0.71; s.mass = 1400; s.vmax = 270; s.gears = 6;
        s.grip = 1.00; s.pedalTime = 0.16; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5788; s.exNoise = 1.21; s.ductLen = 0.33; s.mechLevel = 0.23;
    });

    add("Alfa Busso V6", "3.0 L 60-degree, the singing Italian six", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.44, 0.48, 0.42, 0.50, 0.45, 0.47});
        s.litres = 3.0; s.boreStroke = 1.29; s.compression = 10.0; s.idle = 800; s.redline = 7000; s.inertia = 0.16;
        s.breath = 1.08; s.evo = 120; s.evc = 384; s.ivo = 338; s.ivc = 602; s.burnVar = 0.05;
        s.headerDia = 0.042;
        s.exhaust = {{0.65, 0.055, 9000, 0.97}, {0.32, 0.120, 4000, 0.94}, {0.42, 0.052, 9000, 0.97}};
        s.crossAfter = 1; s.crossMix = 0.5; s.steep = 1.1; s.crackle = 0.5;
        s.inLevel = 0.71; s.mechLevel = 0.27;
        s.mass = 1450; s.vmax = 250; s.gears = 5;
        s.grip = 0.90; s.pedalTime = 0.18;
        s.shiftTime = 0.28;
        s.gearbox = Gearbox::Manual;
        s.airHz = 6484; s.exNoise = 1.03; s.ductLen = 0.32;
    });

    add("Porsche GT3 Flat-6", "4.0 L naturally aspirated, 9000 rpm, ITBs", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.40, 0.44, 0.42, 0.46, 0.41, 0.45});
        s.litres = 4.0; s.boreStroke = 1.25; s.compression = 13.3; s.idle = 950; s.redline = 9000; s.inertia = 0.18;
        s.breath = 1.25; s.evo = 126; s.evc = 380; s.ivo = 344; s.ivc = 600; s.burnVar = 0.035; s.vvt = 18;
        s.headerDia = 0.044;
        s.exhaust = {{0.50, 0.058, 12000, 0.98}, {0.28, 0.100, 6000, 0.95}, {0.35, 0.055, 12000, 0.98}};
        s.crossAfter = 1; s.crossMix = 0.5; s.steep = 1.3; s.crackle = 0.5;
        s.inLevel = 0.95; s.mechLevel = 0.49;
        s.mass = 1435; s.vmax = 318; s.gears = 7; s.shiftTime = 0.07; s.cdA = 0.72;
        s.grip = 1.25; s.pedalTime = 0.15; s.launchCtl = true; s.launchAt = 0.45; s.limitStyle = Limit::Soft;
        s.gearbox = Gearbox::DCT;
        s.airHz = 7500; s.exNoise = 2.14; s.ductLen = 0.23;
    });

    add("Porsche 911 Turbo", "3.8 L twin-turbo flat-six, AWD launch", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.38, 0.42, 0.40, 0.44, 0.39, 0.43});
        s.litres = 3.8; s.boreStroke = 1.34; s.compression = 9.8; s.idle = 800; s.redline = 7200; s.inertia = 0.22;
        s.breath = 1.12; s.evo = 124; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.04; s.vvt = 16;
        s.headerDia = 0.046;
        s.exhaust = {{0.20, 0.055, 3800, 0.84}, {1.4, 0.070, 8000, 0.97}, {0.40, 0.140, 3200, 0.94}, {0.45, 0.070, 8000, 0.97}};
        s.steep = 1.1; s.crackle = 0.4;
        s.blown = Blown::Turbo; s.boostBar = 1.6; s.spool = 1.3; s.whistle = 1.3;
        s.inLevel = 0.72; s.mass = 1595; s.vmax = 330; s.gears = 7; s.shiftTime = 0.07;
        s.grip = 1.35; s.drive = Drive::All; s.launchCtl = true; s.launchAt = 0.40; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::DCT;
        s.airHz = 7500; s.exNoise = 2.05; s.ductLen = 0.22; s.mechLevel = 0.25;
    });

    add("Jaguar XK Six", "3.8 L twin-cam straight six, 1950s", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.52, 0.56, 0.54, 0.58, 0.53, 0.57});
        s.litres = 3.8; s.boreStroke = 0.82; s.compression = 9.0; s.idle = 700; s.redline = 5500; s.inertia = 0.24;
        s.breath = 0.95; s.evo = 126; s.evc = 374; s.ivo = 346; s.ivc = 592; s.burnVar = 0.07;
        s.headerDia = 0.045;
        s.exhaust = {{0.80, 0.060, 7500, 0.97}, {0.40, 0.140, 3000, 0.94}, {0.60, 0.056, 7500, 0.97}};
        s.steep = 0.95; s.crackle = 0.15;
        s.inLevel = 0.42; s.mechLevel = 0.23;
        s.mass = 1220; s.vmax = 240; s.gears = 4; s.shiftTime = 0.35;
        s.grip = 0.85; s.pedalTime = 0.22;
        s.gearbox = Gearbox::Manual;
        s.airHz = 4207; s.exNoise = 0.82; s.ductLen = 0.59;
    });

    add("BMW B58 Turbo", "3.0 L turbo six, torque-converter automatic", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.42, 0.45, 0.44, 0.47, 0.43, 0.46});
        s.litres = 3.0; s.boreStroke = 0.92; s.compression = 11; s.idle = 700; s.redline = 7000; s.inertia = 0.19;
        s.breath = 1.08; s.evo = 124; s.evc = 380; s.ivo = 342; s.ivc = 596; s.burnVar = 0.04; s.vvt = 30;
        s.headerDia = 0.044;
        s.exhaust = {{0.15, 0.052, 3000, 0.80}, {1.7, 0.076, 7500, 0.97}, {0.45, 0.150, 2800, 0.94}, {0.50, 0.076, 7500, 0.97}};
        s.steep = 1.05; s.crackle = 0.6;
        s.blown = Blown::Turbo; s.boostBar = 1.4; s.spool = 0.7; s.whistle = 1.1;
        s.converter = true;
        s.inLevel = 0.49; s.mass = 1550; s.vmax = 250; s.gears = 8; s.spread = 5.0; s.shiftTime = 0.30;
        s.grip = 1.00; s.limitStyle = Limit::Soft;
        s.gearbox = Gearbox::Auto;
        s.airHz = 6151; s.exNoise = 1.02; s.ductLen = 0.37; s.mechLevel = 0.20;
    });

    add("AMG 2.0 Turbo Four", "2.0 L, the strongest series four, big turbo", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.20, 0.23, 0.22, 0.24});
        s.litres = 2.0; s.boreStroke = 0.90; s.compression = 9.0; s.idle = 850; s.redline = 7200; s.inertia = 0.13;
        s.breath = 1.1; s.evo = 124; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.045; s.vvt = 24;
        s.headerDia = 0.042;
        s.exhaust = {{0.14, 0.048, 3000, 0.80}, {1.5, 0.065, 8000, 0.97}, {0.40, 0.145, 2800, 0.94}, {0.45, 0.065, 8000, 0.97}};
        s.steep = 1.1; s.crackle = 0.85; s.exNoise = 1.10;
        s.blown = Blown::Turbo; s.boostBar = 1.8; s.spool = 1.5; s.bov = Valve::BlowOff; s.whistle = 1.4;
        s.inLevel = 0.54; s.mass = 1550; s.vmax = 270; s.gears = 8; s.shiftTime = 0.08;
        s.grip = 1.20; s.drive = Drive::All; s.launchCtl = true; s.launchAt = 0.38; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::DCT;
        s.airHz = 5941; s.ductLen = 0.35; s.mechLevel = 0.21;
    });

    add("Mach IV Triple", "750 cc two-stroke triple, three silencers", [](EngineSpec& s) {
        s.kind = Kind::TwoStroke;
        s.cyl = layout({0, 120, 240}, {0, 1, 2}, {0.16, 0.18, 0.17});
        s.litres = 0.75; s.boreStroke = 1.16; s.compression = 7.5; s.idle = 1200; s.redline = 7500; s.inertia = 0.045;
        s.breath = 1.5; s.evo = 84; s.ivo = 112; s.burnVar = 0.065; s.burnDur = 48; s.friction = 1.6;
        s.headerDia = 0.042;
        s.exhaust = {{0.22, 0.050, 12000, 0.99}, {0.18, 0.075, 12000, 0.99}, {0.20, 0.105, 12000, 0.99},
                     {0.10, 0.060, 12000, 0.99}, {0.20, 0.028, 12000, 0.98}, {0.20, 0.040, 7500, 0.96}};
        s.steep = 1.3; s.crackle = 0.3; s.runnerLen = 0.13; s.plenum = 0.8; s.ductLen = 0.28;
        s.inLevel = 0.49; s.mechLevel = 0.30;
        s.mass = 205; s.vmax = 200; s.gears = 5; s.spread = 3.0; s.shiftTime = 0.2;
        s.block = {{1200, 2600, 4800}};
        s.grip = 0.80; s.squeal = 0.5; s.pedalTime = 0.12;
        s.gearbox = Gearbox::Manual;
        s.airHz = 7500; s.exNoise = 1.83;
    });

    add("GP250 Two-stroke", "250 cc Grand Prix twin, chambers at 11,500", [](EngineSpec& s) {
        s.kind = Kind::TwoStroke;
        s.cyl = layout({0, 180}, {0, 1}, {0.16, 0.17});
        s.litres = 0.25; s.boreStroke = 0.99; s.compression = 8.0; s.idle = 1800; s.redline = 11500; s.inertia = 0.012;
        s.breath = 1.6; s.evo = 88; s.ivo = 118; s.burnVar = 0.08; s.burnDur = 42; s.friction = 1.6;
        s.headerDia = 0.038;
        s.exhaust = {{0.18, 0.045, 14000, 0.99}, {0.15, 0.065, 14000, 0.99}, {0.18, 0.095, 14000, 0.99},
                     {0.09, 0.055, 14000, 0.99}, {0.18, 0.024, 14000, 0.98}, {0.16, 0.032, 8000, 0.97}};
        s.steep = 1.3; s.crackle = 0.35; s.runnerLen = 0.11; s.plenum = 0.5; s.ductLen = 0.24;
        s.inLevel = 0.65; s.mechLevel = 0.38;
        s.mass = 110; s.vmax = 220; s.gears = 6; s.spread = 2.6; s.shiftTime = 0.07;
        s.block = {{1500, 3200, 6000}};
        s.grip = 0.90; s.squeal = 0.5; s.pedalTime = 0.11;
        s.gearbox = Gearbox::Sequential;
        s.airHz = 7500; s.exNoise = 1.95;
    });

    add("Rotax Kart 125", "125 cc single-speed kart, 14,800 rpm ring-ding", [](EngineSpec& s) {
        s.kind = Kind::TwoStroke;
        s.cyl = layout({0}, {0}, {0.14});
        s.litres = 0.125; s.boreStroke = 1.0; s.compression = 9.0; s.idle = 2500; s.redline = 14800; s.inertia = 0.006;
        s.breath = 1.6; s.evo = 90; s.ivo = 120; s.burnVar = 0.10; s.burnDur = 40; s.friction = 1.7;
        s.headerDia = 0.036;
        s.exhaust = {{0.16, 0.042, 14000, 0.99}, {0.14, 0.060, 14000, 0.99}, {0.18, 0.090, 14000, 0.99},
                     {0.08, 0.050, 14000, 0.99}, {0.16, 0.022, 14000, 0.98}, {0.18, 0.030, 7000, 0.96}};
        s.steep = 1.3; s.crackle = 0.3; s.runnerLen = 0.10; s.plenum = 0.4; s.ductLen = 0.31;
        s.inLevel = 0.51; s.mechLevel = 0.36;
        s.mass = 85; s.vmax = 130; s.gears = 1; s.shiftTime = 0.1;
        s.block = {{1700, 3600, 7000}};
        s.grip = 0.70; s.squeal = 0.8; s.pedalTime = 0.11;
        s.gearbox = Gearbox::Manual;
        s.airHz = 7500; s.exNoise = 1.59;
    });

    add("BMW Boxer Twin", "1.17 L air-cooled flat twin, shaft drive", [](EngineSpec& s) {
        s.cyl = layout({0, 360}, {0, 1}, {0.45, 0.50});
        s.litres = 1.17; s.boreStroke = 1.38; s.compression = 12; s.idle = 1100; s.redline = 7500; s.inertia = 0.09;
        s.breath = 1.1; s.evo = 120; s.evc = 384; s.ivo = 338; s.ivc = 602; s.burnVar = 0.05;
        s.headerDia = 0.045;
        s.exhaust = {{0.70, 0.055, 9000, 0.97}, {0.30, 0.110, 4000, 0.94}, {0.35, 0.050, 9000, 0.97}};
        s.steep = 1.2; s.crackle = 0.45;
        s.inLevel = 0.60; s.mechLevel = 0.42;
        s.mass = 222; s.vmax = 200; s.gears = 5; s.spread = 3.2; s.shiftTime = 0.28;
        s.block = {{900, 2000, 4000}};
        s.grip = 0.95; s.squeal = 0.7; s.pedalTime = 0.14;
        s.gearbox = Gearbox::Manual;
        s.airHz = 6608; s.exNoise = 1.77; s.ductLen = 0.30;
    });

    add("Honda CB750 Four", "750 cc air-cooled four, 1969 superbike", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.55, 0.58, 0.58, 0.55});
        s.litres = 0.75; s.boreStroke = 0.97; s.compression = 9.0; s.idle = 1000; s.redline = 8500; s.inertia = 0.035;
        s.breath = 1.05; s.evo = 124; s.evc = 378; s.ivo = 344; s.ivc = 596; s.burnVar = 0.06; s.friction = 1.3;
        s.headerDia = 0.034;
        s.exhaust = {{0.75, 0.045, 11000, 0.98}, {0.30, 0.070, 6000, 0.96}, {0.08, 0.045, 11000, 0.99}};
        s.steep = 1.2; s.crackle = 0.3; s.runnerLen = 0.14; s.plenum = 1.2; s.ductLen = 0.26;
        s.inLevel = 0.59; s.mechLevel = 0.35;
        s.mass = 249; s.vmax = 180; s.gears = 5; s.spread = 3.0; s.shiftTime = 0.25;
        s.block = {{1100, 2400, 4500}};
        s.grip = 0.85; s.squeal = 0.6; s.pedalTime = 0.13;
        s.gearbox = Gearbox::Manual;
        s.airHz = 7411; s.exNoise = 1.85;
    });

    add("Lycoming Flat-4", "5.9 L air-cooled aircraft four and prop", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0, 1}, {0.35, 0.42, 0.38, 0.45});
        s.litres = 5.9; s.boreStroke = 1.17; s.compression = 8.5; s.idle = 600; s.redline = 2700; s.inertia = 2.2;
        s.breath = 1.0; s.evo = 116; s.evc = 386; s.ivo = 334; s.ivc = 600; s.burnVar = 0.08; s.friction = 1.2;
        s.headerDia = 0.055;
        s.exhaust = {{0.50, 0.060, 9000, 0.98}, {0.30, 0.060, 9000, 0.98}};
        s.steep = 1.1; s.crackle = 0.2; s.exNoise = 0.8; s.airHz = 2800; s.plenum = 8; s.runnerLen = 0.45;
        s.inLevel = 0.25; s.mechLevel = 0.25; s.propeller = true; s.propGear = 1.0; s.propBlades = 2; s.propLevel = 0.55;
        s.block = {{500, 1100, 2200}};
        s.pedalTime = 0.8;
        s.gearbox = Gearbox::Manual;
    });

    add("Bugatti W16", "8.0 L quad-turbo, 420 km/h of sixteen", [](EngineSpec& s) {
        // Two VR8s in one block, modelled as two banks of eight.
        s.cyl = layout(even(16), {0, 1}, {0.36, 0.38, 0.37, 0.39, 0.36, 0.38, 0.37, 0.39, 0.36, 0.38, 0.37, 0.39, 0.36, 0.38, 0.37, 0.39});
        s.litres = 8.0; s.boreStroke = 0.93; s.compression = 9.3; s.idle = 800; s.redline = 6800; s.inertia = 0.55;
        s.breath = 1.1; s.evo = 122; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.04;
        s.headerDia = 0.046;
        s.exhaust = {{0.20, 0.055, 3500, 0.85}, {1.2, 0.070, 7500, 0.97}, {0.40, 0.140, 3000, 0.94}, {0.45, 0.070, 7500, 0.97}};
        s.steep = 1.1; s.crackle = 0.3;
        s.blown = Blown::Turbo; s.boostBar = 1.8; s.spool = 1.4; s.whistle = 1.2;
        s.inLevel = 0.61; s.mechLevel = 0.29;
        s.mass = 1995; s.vmax = 420; s.gears = 7; s.shiftTime = 0.08; s.cdA = 0.75;
        s.grip = 1.30; s.drive = Drive::All; s.launchCtl = true; s.launchAt = 0.35; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::DCT;
        s.airHz = 7500; s.exNoise = 1.77; s.ductLen = 0.24;
    });

    add("GR Yaris Turbo", "1.6 L rally three, anti-lag pops on lift-off", [](EngineSpec& s) {
        s.cyl = layout(even(3), {0}, {0.34, 0.38, 0.36});
        s.litres = 1.6; s.boreStroke = 0.97; s.compression = 10.5; s.idle = 850; s.redline = 6500; s.inertia = 0.09;
        s.breath = 1.08; s.evo = 124; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.05;
        s.headerDia = 0.040;
        s.exhaust = {{0.15, 0.050, 3400, 0.84}, {1.5, 0.065, 8000, 0.97}, {0.40, 0.130, 3000, 0.94}, {0.45, 0.065, 8000, 0.97}};
        s.steep = 1.15; s.crackle = 1.0; s.exNoise = 0.78; s.antilag = 0.85;
        s.blown = Blown::Turbo; s.boostBar = 1.7; s.spool = 1.0; s.bov = Valve::BlowOff; s.whistle = 1.4;
        s.inLevel = 0.44; s.mass = 1280; s.vmax = 230; s.gears = 6;
        s.grip = 1.20; s.drive = Drive::All; s.launchCtl = true; s.launchAt = 0.40; s.limitStyle = Limit::Fuel;
        s.shiftTime = 0.25;
        s.gearbox = Gearbox::Manual;
        s.airHz = 4489; s.ductLen = 0.61; s.mechLevel = 0.15;
    });


    add("GT500 Predator SC", "5.2 L supercharged, cross-plane roar, seven-speed DCT", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.64, 0.78, 0.70, 0.84, 0.74, 0.67, 0.81, 0.73});
        s.litres = 5.2; s.boreStroke = 1.01; s.compression = 9.5; s.idle = 800; s.redline = 7500; s.inertia = 0.34;
        s.breath = 1.12; s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.04; s.vvt = 20;
        s.headerDia = 0.049;
        s.exhaust = {{1.1, 0.060, 9000, 0.97}, {0.45, 0.085, 3200, 0.95}, {0.9, 0.070, 2400, 0.94}, {0.45, 0.064, 8000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.3; s.steep = 1.0; s.crackle = 0.55;
        s.blown = Blown::Roots; s.boostBar = 0.83; s.whistle = 0.55;
        s.inLevel = 0.59; s.mass = 1905; s.vmax = 290; s.gears = 7; s.shiftTime = 0.08; s.pedalTime = 0.18;
        s.grip = 1.05; s.launchCtl = true; s.launchAt = 0.38; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::DCT;
        s.airHz = 5339; s.exNoise = 1.22; s.ductLen = 0.37; s.mechLevel = 0.20;
    });

    add("GT500 Trinity SC", "5.8 L supercharged, the 662 hp hammer, six-speed manual", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.66, 0.80, 0.72, 0.86, 0.76, 0.69, 0.83, 0.75});
        s.litres = 5.8; s.boreStroke = 0.91; s.compression = 9.0; s.idle = 750; s.redline = 6500; s.inertia = 0.38;
        s.breath = 1.1; s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.045;
        s.headerDia = 0.050;
        s.exhaust = {{1.15, 0.060, 9000, 0.97}, {0.40, 0.085, 3200, 0.95}, {0.8, 0.070, 2400, 0.94}, {0.4, 0.064, 8000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.3; s.steep = 1.0; s.crackle = 0.5;
        s.blown = Blown::Roots; s.boostBar = 0.97; s.whistle = 0.85;
        s.inLevel = 0.82; s.mass = 1760; s.vmax = 322; s.gears = 6; s.shiftTime = 0.30; s.pedalTime = 0.19;
        s.grip = 1.0; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 7500; s.exNoise = 2.04; s.ductLen = 0.23; s.mechLevel = 0.26;
    });

    add("Terminator Cobra SC", "4.6 L supercharged, Eaton whine over a deep burble", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.58, 0.70, 0.62, 0.76, 0.66, 0.60, 0.73, 0.65});
        s.litres = 4.6; s.boreStroke = 1.0; s.compression = 8.5; s.idle = 750; s.redline = 6500; s.inertia = 0.30;
        s.breath = 1.08; s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.045;
        s.headerDia = 0.046;
        s.exhaust = {{1.0, 0.056, 9000, 0.97}, {0.40, 0.080, 3200, 0.95}, {0.7, 0.066, 2400, 0.94}, {0.4, 0.060, 8000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.3; s.steep = 1.0; s.crackle = 0.45;
        s.blown = Blown::Roots; s.boostBar = 0.55; s.whistle = 1.25;
        s.inLevel = 0.55; s.mass = 1660; s.vmax = 278; s.gears = 6; s.shiftTime = 0.28; s.pedalTime = 0.18;
        s.grip = 0.95; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 4667; s.exNoise = 1.32; s.ductLen = 0.43; s.mechLevel = 0.18;
    });

    add("Corvette Z06 LT4", "6.2 L supercharged pushrod, NPP bark and lift-off pops", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.70, 0.84, 0.74, 0.92, 0.78, 0.72, 0.88, 0.82});
        s.litres = 6.2; s.boreStroke = 1.12; s.compression = 10.0; s.idle = 725; s.redline = 6600; s.inertia = 0.33;
        s.breath = 1.12; s.evo = 120; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.04;
        s.headerDia = 0.052;
        s.exhaust = {{1.2, 0.062, 9000, 0.97}, {0.35, 0.110, 3600, 0.95}, {0.85, 0.068, 2300, 0.94}, {0.4, 0.060, 8500, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.35; s.steep = 1.05; s.crackle = 0.85;
        s.blown = Blown::Roots; s.boostBar = 0.65; s.whistle = 0.9;
        s.inLevel = 0.50; s.mass = 1598; s.vmax = 297; s.gears = 8; s.shiftTime = 0.28; s.pedalTime = 0.17;
        s.grip = 1.15; s.launchCtl = true; s.launchAt = 0.35; s.limitStyle = Limit::Fuel;
        s.converter = true;
        s.gearbox = Gearbox::Auto;
        s.airHz = 4987; s.exNoise = 1.37; s.ductLen = 0.38; s.mechLevel = 0.19;
    });

    add("Corvette C8 Z06", "5.5 L flat-plane, 8,600 rpm howl from corner mufflers", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1}, {0.60, 0.62, 0.61, 0.63, 0.60, 0.62, 0.61, 0.63});
        s.litres = 5.5; s.boreStroke = 1.30; s.compression = 12.5; s.idle = 1050; s.redline = 8600; s.inertia = 0.20;
        s.breath = 1.22; s.evo = 124; s.evc = 380; s.ivo = 344; s.ivc = 600; s.burnVar = 0.04; s.vvt = 28;
        s.headerDia = 0.044;
        s.exhaust = {{0.62, 0.058, 11000, 0.98}, {0.30, 0.100, 4200, 0.96}, {0.8, 0.066, 2100, 0.94}, {0.35, 0.060, 9000, 0.98}};
        s.crossAfter = 1; s.crossMix = 0.15; s.steep = 1.25; s.crackle = 0.5;
        s.inLevel = 0.59; s.mass = 1566; s.vmax = 304; s.gears = 8; s.shiftTime = 0.08; s.pedalTime = 0.16;
        s.grip = 1.30; s.launchCtl = true; s.launchAt = 0.42; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::DCT;
        s.airHz = 5221; s.exNoise = 1.46; s.ductLen = 0.44; s.mechLevel = 0.20;
    });

    add("BMW M4 S58", "3.0 L turbo six, unequal pipes, rasp and bangs", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.30, 0.46, 0.38, 0.52, 0.35, 0.49});
        s.litres = 3.0; s.boreStroke = 0.93; s.compression = 9.3; s.idle = 800; s.redline = 7200; s.inertia = 0.20;
        s.breath = 1.08; s.evo = 124; s.evc = 380; s.ivo = 342; s.ivc = 596; s.burnVar = 0.045; s.vvt = 30;
        s.headerDia = 0.044;
        s.exhaust = {{0.14, 0.050, 3200, 0.82}, {1.6, 0.076, 7500, 0.97}, {0.5, 0.150, 2600, 0.94}, {0.55, 0.076, 7500, 0.97}};
        s.steep = 1.1; s.crackle = 1.0; s.exNoise = 1.03;
        s.blown = Blown::Turbo; s.boostBar = 1.35; s.spool = 0.75; s.whistle = 1.15;
        s.converter = true;
        s.inLevel = 0.61; s.mass = 1775; s.vmax = 290; s.gears = 8; s.spread = 5.2; s.shiftTime = 0.22; s.pedalTime = 0.16;
        s.grip = 1.15; s.drive = Drive::All; s.limitStyle = Limit::Soft;
        s.gearbox = Gearbox::Auto;
        s.airHz = 5908; s.ductLen = 0.37; s.mechLevel = 0.22;
    });


    add("GT-R VR38", "3.8 L twin-turbo V6, titanium exhaust, all-wheel launch", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.44, 0.48, 0.46, 0.50, 0.45, 0.49});
        s.litres = 3.8; s.boreStroke = 1.08; s.compression = 9.0; s.idle = 750; s.redline = 7100; s.inertia = 0.19;
        s.breath = 1.05; s.evo = 124; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.04; s.vvt = 20;
        s.headerDia = 0.044;
        s.exhaust = {{0.15, 0.052, 3200, 0.82}, {1.7, 0.076, 7500, 0.97}, {0.45, 0.145, 2700, 0.94}, {0.5, 0.076, 7500, 0.97}};
        s.crossAfter = 1; s.crossMix = 0.35; s.steep = 1.05; s.crackle = 0.6;
        s.blown = Blown::Turbo; s.boostBar = 1.0; s.spool = 0.85; s.bov = Valve::BlowOff; s.whistle = 1.1;
        s.inLevel = 0.61; s.mass = 1765; s.vmax = 315; s.gears = 6; s.shiftTime = 0.08; s.pedalTime = 0.16;
        s.grip = 1.20; s.drive = Drive::All; s.launchCtl = true; s.launchAt = 0.38; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::DCT;
        s.airHz = 6353; s.exNoise = 1.12; s.ductLen = 0.35; s.mechLevel = 0.22;
    });

    add("BMW M5 S85", "5.0 L V10, uneven split-pin firing, 8,250 rpm howl", [](EngineSpec& s) {
        // Split crankpins put the exhaust pulses 54 or 126 degrees apart instead of evenly:
        // that unevenness is the S85's dirty snarl next to a regular V10.
        s.cyl = layout({0, 54, 144, 216, 342, 414, 468, 558, 630, 666}, {0, 1, 0, 1, 0, 1, 0, 1, 0, 1},
                       {0.58, 0.62, 0.60, 0.64, 0.59, 0.63, 0.61, 0.65, 0.60, 0.62});
        s.litres = 5.0; s.boreStroke = 1.22; s.compression = 12.0; s.idle = 950; s.redline = 8250; s.inertia = 0.20;
        s.breath = 1.18; s.evo = 122; s.evc = 384; s.ivo = 338; s.ivc = 602; s.burnVar = 0.04; s.vvt = 24;
        s.headerDia = 0.042;
        s.exhaust = {{0.85, 0.058, 10500, 0.98}, {0.30, 0.110, 4800, 0.95}, {0.55, 0.058, 10500, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.3; s.steep = 1.2; s.crackle = 0.55;
        s.inLevel = 0.95; s.mass = 1855; s.vmax = 305; s.gears = 7; s.shiftTime = 0.12; s.pedalTime = 0.16;
        s.grip = 1.0; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Sequential;
        s.airHz = 7500; s.exNoise = 2.02; s.ductLen = 0.22; s.mechLevel = 0.25;
    });

    add("SLS AMG M159", "6.2 L NA V8, the last hand-built AMG hammer", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.66, 0.80, 0.70, 0.88, 0.74, 0.68, 0.84, 0.78});
        s.litres = 6.2; s.boreStroke = 1.08; s.compression = 11.3; s.idle = 700; s.redline = 7200; s.inertia = 0.30;
        s.breath = 1.15; s.evo = 120; s.evc = 382; s.ivo = 340; s.ivc = 600; s.burnVar = 0.04;
        s.headerDia = 0.050;
        s.exhaust = {{1.35, 0.062, 9000, 0.97}, {0.35, 0.120, 3800, 0.95}, {0.5, 0.060, 9000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.45; s.steep = 1.1; s.crackle = 0.55;
        s.inLevel = 0.53; s.mass = 1620; s.vmax = 317; s.gears = 7; s.shiftTime = 0.09; s.pedalTime = 0.17;
        s.grip = 1.05; s.launchCtl = true; s.launchAt = 0.40; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::DCT;
        s.airHz = 5504; s.exNoise = 1.25; s.ductLen = 0.42; s.mechLevel = 0.19;
    });

    add("426 Hemi V8", "7.0 L big-cam hemi, solid lifters, cross-ram lope", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.72, 0.86, 0.78, 0.92, 0.82, 0.75, 0.89, 0.81});
        s.litres = 7.0; s.boreStroke = 1.13; s.compression = 10.5; s.idle = 750; s.redline = 6000; s.inertia = 0.42;
        s.breath = 1.05; s.evo = 112; s.evc = 396; s.ivo = 324; s.ivc = 612; s.burnVar = 0.10;
        s.headerDia = 0.054;
        s.exhaust = {{1.5, 0.064, 8500, 0.97}, {0.45, 0.145, 3000, 0.93}, {0.5, 0.060, 8500, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.35; s.steep = 1.0; s.crackle = 0.3;
        s.inLevel = 0.56; s.mechLevel = 0.35; s.mass = 1740; s.vmax = 225; s.gears = 4; s.shiftTime = 0.35; s.pedalTime = 0.22;
        s.grip = 0.85;
        s.gearbox = Gearbox::Manual;
        s.airHz = 4591; s.exNoise = 1.41; s.ductLen = 0.46;
    });

    add("Panigale V4", "1.1 L counter-rotating V4, 14,000 rpm wail", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0, 1}, {0.40, 0.44, 0.42, 0.46});
        s.litres = 1.1; s.boreStroke = 1.51; s.compression = 14.0; s.idle = 1500; s.redline = 14000; s.inertia = 0.026;
        s.breath = 1.30; s.evo = 116; s.evc = 392; s.ivo = 330; s.ivc = 612; s.friction = 1.5;
        s.headerDia = 0.038;
        s.exhaust = {{0.45, 0.048, 14000, 0.99}, {0.20, 0.070, 7000, 0.96}, {0.06, 0.050, 14000, 0.99}};
        s.steep = 1.3; s.crackle = 0.8; s.runnerLen = 0.12; s.plenum = 2.0; s.ductLen = 0.19;
        s.inLevel = 0.89; s.mass = 198; s.vmax = 299; s.gears = 6; s.spread = 2.7; s.shiftTime = 0.055;
        s.block = {{1500, 3100, 5600}};
        s.grip = 1.10; s.squeal = 0.7; s.pedalTime = 0.13; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Sequential;
        s.airHz = 7500; s.exNoise = 1.82; s.mechLevel = 0.24;
    });

    add("McLaren F1 V12", "6.1 L, no catalysts, the 240 mph original", [](EngineSpec& s) {
        s.cyl = layout(even(12), {0, 1}, {0.54, 0.56, 0.55, 0.57, 0.54, 0.56, 0.55, 0.57, 0.54, 0.56, 0.55, 0.57});
        s.litres = 6.1; s.boreStroke = 0.99; s.compression = 11.0; s.idle = 1000; s.redline = 7500; s.inertia = 0.17;
        s.breath = 1.18; s.evo = 124; s.evc = 382; s.ivo = 344; s.ivc = 600; s.burnVar = 0.04;
        s.headerDia = 0.044;
        s.exhaust = {{0.70, 0.062, 11000, 0.98}, {0.30, 0.120, 4500, 0.95}, {0.45, 0.058, 11000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.25; s.steep = 1.15; s.crackle = 0.5;
        s.inLevel = 0.75; s.mass = 1140; s.vmax = 386; s.gears = 6; s.shiftTime = 0.30; s.pedalTime = 0.17;
        s.grip = 1.0; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 7500; s.exNoise = 2.13; s.ductLen = 0.24; s.mechLevel = 0.25;
    });
    add("SR20DET Turbo", "2.0 L turbo four, Silvia S15, blow-off flutter", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.40, 0.44, 0.42, 0.46});
        s.litres = 2.0; s.boreStroke = 0.86; s.compression = 9.0; s.idle = 750; s.redline = 7500; s.inertia = 0.13;
        s.breath = 1.02; s.evo = 124; s.evc = 378; s.ivo = 346; s.ivc = 594; s.burnVar = 0.04;
        s.headerDia = 0.042;
        s.exhaust = {{0.15, 0.050, 3200, 0.82}, {1.5, 0.063, 6800, 0.97}, {0.40, 0.145, 2800, 0.93}, {0.45, 0.063, 6800, 0.97}};
        s.steep = 1.05; s.crackle = 0.85;
        s.blown = Blown::Turbo; s.boostBar = 1.2; s.spool = 0.8; s.whistle = 1.0; s.bov = Valve::BlowOff;
        s.inLevel = 0.35; s.mass = 1250; s.vmax = 235; s.gears = 6; s.spread = 4.6; s.shiftTime = 0.28;
        s.grip = 0.95; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 4433; s.exNoise = 0.78; s.ductLen = 0.61; s.mechLevel = 0.13;
    });

    add("4G63T Evo Turbo", "2.0 L turbo four, Lancer Evolution IX, AWD launch", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.42, 0.46, 0.43, 0.47});
        s.litres = 2.0; s.boreStroke = 0.84; s.compression = 8.8; s.idle = 800; s.redline = 7500; s.inertia = 0.13;
        s.breath = 1.03; s.evo = 122; s.evc = 380; s.ivo = 344; s.ivc = 596; s.burnVar = 0.04;
        s.headerDia = 0.043;
        s.exhaust = {{0.15, 0.050, 3100, 0.81}, {1.4, 0.067, 6600, 0.96}, {0.35, 0.150, 2600, 0.92}, {0.40, 0.067, 6600, 0.96}};
        s.steep = 1.15; s.crackle = 0.7;
        s.blown = Blown::Turbo; s.boostBar = 1.3; s.spool = 0.75; s.whistle = 1.2; s.bov = Valve::BlowOff;
        s.inLevel = 0.56; s.mass = 1390; s.vmax = 255; s.gears = 6; s.spread = 4.8; s.shiftTime = 0.28;
        s.grip = 1.35; s.drive = Drive::All; s.launchCtl = true; s.launchAt = 0.42; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 6258; s.exNoise = 1.11; s.ductLen = 0.37; s.mechLevel = 0.22;
    });

    add("K20C Type R", "2.0 L turbo four, Civic Type R, VTEC takes over", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.38, 0.42, 0.40, 0.44});
        s.litres = 2.0; s.boreStroke = 1.0; s.compression = 9.8; s.idle = 800; s.redline = 7000; s.inertia = 0.12;
        s.breath = 1.1; s.evo = 122; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.035; s.vtecAt = 5500;
        s.headerDia = 0.042;
        s.exhaust = {{0.15, 0.050, 3200, 0.82}, {1.6, 0.064, 7000, 0.97}, {0.40, 0.145, 2800, 0.93}, {0.45, 0.064, 7000, 0.97}};
        s.steep = 1.0; s.crackle = 0.55;
        s.blown = Blown::Turbo; s.boostBar = 1.5; s.spool = 0.7; s.whistle = 1.0;
        s.inLevel = 0.59; s.mass = 1390; s.vmax = 275; s.gears = 6; s.spread = 4.4; s.shiftTime = 0.22;
        s.grip = 1.25; s.drive = Drive::Front; s.launchCtl = true; s.launchAt = 0.42; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 6097; s.exNoise = 1.08; s.ductLen = 0.36; s.mechLevel = 0.23;
    });

    add("RB25DET Turbo", "2.5 L turbo six, Skyline GTST, single-turbo howl", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.40, 0.44, 0.43, 0.46, 0.41, 0.45});
        s.litres = 2.5; s.boreStroke = 1.18; s.compression = 8.5; s.idle = 750; s.redline = 7000; s.inertia = 0.17;
        s.breath = 1.05; s.evo = 124; s.evc = 380; s.ivo = 342; s.ivc = 596; s.burnVar = 0.04;
        s.headerDia = 0.046;
        s.exhaust = {{0.16, 0.054, 2900, 0.80}, {1.7, 0.078, 7400, 0.97}, {0.45, 0.155, 2750, 0.94}, {0.50, 0.078, 7400, 0.97}};
        s.steep = 1.1; s.crackle = 0.75;
        s.blown = Blown::Turbo; s.boostBar = 1.4; s.spool = 0.75; s.whistle = 1.2; s.bov = Valve::BlowOff;
        s.inLevel = 0.55; s.mass = 1420; s.vmax = 255; s.gears = 5; s.spread = 4.6; s.shiftTime = 0.28;
        s.grip = 1.0; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5424; s.exNoise = 1.23; s.ductLen = 0.30; s.mechLevel = 0.19;
    });

    add("Audi RS3 Five", "2.5 L five-cylinder turbo, RS3, warble and bangs", [](EngineSpec& s) {
        s.cyl = layout(even(5), {0}, {0.42, 0.48, 0.45, 0.51, 0.44});
        s.litres = 2.5; s.boreStroke = 0.92; s.compression = 10.0; s.idle = 750; s.redline = 7700; s.inertia = 0.16;
        s.breath = 1.08; s.evo = 120; s.evc = 382; s.ivo = 342; s.ivc = 596; s.burnVar = 0.05;
        s.headerDia = 0.046;
        s.exhaust = {{0.16, 0.055, 4200, 0.84}, {1.6, 0.082, 9000, 0.97}, {0.45, 0.070, 9000, 0.97}};
        s.steep = 1.2; s.crackle = 0.95; s.exNoise = 1.03;
        s.blown = Blown::Turbo; s.boostBar = 1.6; s.spool = 0.65; s.whistle = 1.1;
        s.inLevel = 0.54; s.mass = 1575; s.vmax = 270; s.gears = 7; s.spread = 4.8; s.shiftTime = 0.09;
        s.grip = 1.3; s.drive = Drive::All; s.launchCtl = true; s.launchAt = 0.40; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::DCT;
        s.airHz = 6320; s.ductLen = 0.37; s.mechLevel = 0.19;
    });

    add("BMW S55 Twin-turbo", "3.0 L twin-turbo six, M4, straight-six rasp", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.44, 0.48, 0.46, 0.49, 0.45, 0.47});
        s.litres = 3.0; s.boreStroke = 0.93; s.compression = 10.2; s.idle = 700; s.redline = 7600; s.inertia = 0.18;
        s.breath = 1.1; s.evo = 124; s.evc = 380; s.ivo = 342; s.ivc = 596; s.burnVar = 0.04; s.vvt = 30;
        s.headerDia = 0.045;
        s.exhaust = {{0.15, 0.052, 3000, 0.80}, {1.7, 0.078, 7600, 0.97}, {0.45, 0.150, 2800, 0.94}, {0.50, 0.078, 7600, 0.97}};
        s.steep = 1.15; s.crackle = 0.9;
        s.blown = Blown::Turbo; s.boostBar = 1.8; s.spool = 0.6; s.whistle = 1.15;
        s.inLevel = 0.56; s.mass = 1595; s.vmax = 290; s.gears = 7; s.spread = 5.0; s.shiftTime = 0.08;
        s.grip = 1.1; s.launchCtl = true; s.launchAt = 0.40; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::DCT;
        s.airHz = 5157; s.exNoise = 1.21; s.ductLen = 0.37; s.mechLevel = 0.18;
    });

    add("AMG GT Biturbo V8", "4.0 L biturbo V8, Mercedes-AMG GT, hot-V bark", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.66, 0.80, 0.70, 0.86, 0.74, 0.68, 0.83, 0.77});
        s.litres = 4.0; s.boreStroke = 0.92; s.compression = 10.5; s.idle = 700; s.redline = 7000; s.inertia = 0.20;
        s.breath = 1.08; s.evo = 124; s.evc = 378; s.ivo = 344; s.ivc = 594; s.burnVar = 0.035; s.vvt = 25;
        s.headerDia = 0.048;
        s.exhaust = {{0.14, 0.052, 3100, 0.80}, {1.5, 0.072, 7200, 0.97}, {0.40, 0.150, 2700, 0.94}, {0.45, 0.072, 7200, 0.97}};
        s.steep = 1.05; s.crackle = 0.7;
        s.blown = Blown::Turbo; s.boostBar = 1.2; s.spool = 0.7; s.whistle = 1.0;
        s.inLevel = 0.50; s.mass = 1645; s.vmax = 310; s.gears = 7; s.spread = 5.0; s.shiftTime = 0.09;
        s.grip = 1.15; s.launchCtl = true; s.launchAt = 0.38; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::DCT;
        s.airHz = 5157; s.exNoise = 1.30; s.ductLen = 0.41; s.mechLevel = 0.18;
    });

    add("Camaro ZL1 LT4", "6.2 L supercharged LT4, ZL1, ten-speed street brawler", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.69, 0.83, 0.73, 0.91, 0.77, 0.71, 0.87, 0.81});
        s.litres = 6.2; s.boreStroke = 1.12; s.compression = 10.0; s.idle = 725; s.redline = 6600; s.inertia = 0.33;
        s.breath = 1.12; s.evo = 120; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.04;
        s.headerDia = 0.052;
        s.exhaust = {{1.2, 0.062, 9000, 0.97}, {0.35, 0.110, 3600, 0.95}, {0.85, 0.068, 2300, 0.94}, {0.4, 0.060, 8500, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.35; s.steep = 1.15; s.crackle = 0.85;
        s.blown = Blown::Roots; s.boostBar = 0.65; s.whistle = 0.9;
        s.inLevel = 0.61; s.mass = 1768; s.vmax = 318; s.gears = 10; s.spread = 5.4; s.shiftTime = 0.30;
        s.grip = 1.15; s.pedalTime = 0.17; s.launchCtl = true; s.launchAt = 0.35; s.limitStyle = Limit::Fuel;
        s.converter = true;
        s.gearbox = Gearbox::Auto;
        s.airHz = 5680; s.exNoise = 1.24; s.ductLen = 0.39; s.mechLevel = 0.19;
    });

    add("Demon HEMI SC", "6.2 L supercharged HEMI HO, Challenger Demon, transbrake", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.62, 0.78, 0.68, 0.84, 0.73, 0.65, 0.81, 0.71});
        s.litres = 6.2; s.boreStroke = 1.14; s.compression = 9.5; s.idle = 650; s.redline = 6500; s.inertia = 0.40;
        s.breath = 1.06; s.evo = 116; s.evc = 386; s.ivo = 334; s.ivc = 602; s.burnVar = 0.05; s.vvt = 20;
        s.headerDia = 0.050;
        s.exhaust = {{1.3, 0.070, 8000, 0.97}, {0.45, 0.155, 2800, 0.93}, {0.60, 0.066, 8000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.45; s.steep = 1.15; s.crackle = 0.6; s.exNoise = 2.14;
        s.blown = Blown::Roots; s.boostBar = 0.95; s.whistle = 1.6; s.inLevel = 0.95;
        s.converter = true;
        s.launchCtl = true; s.launchAt = 0.40;
        s.mass = 1940; s.vmax = 327; s.gears = 8; s.spread = 5.2; s.shiftTime = 0.30;
        s.grip = 1.0; s.pedalTime = 0.20; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Auto;
        s.airHz = 7500; s.ductLen = 0.21; s.mechLevel = 0.27;
    });

    add("Corvette C8 LT2", "6.2 L pushrod V8, Corvette Stingray, mid-engine bark", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.68, 0.81, 0.72, 0.89, 0.75, 0.70, 0.85, 0.79});
        s.litres = 6.2; s.boreStroke = 1.13; s.compression = 11.5; s.idle = 750; s.redline = 7100; s.inertia = 0.30;
        s.breath = 1.08; s.evo = 118; s.evc = 384; s.ivo = 338; s.ivc = 600; s.burnVar = 0.04;
        s.headerDia = 0.050;
        s.exhaust = {{1.3, 0.064, 8800, 0.97}, {0.30, 0.140, 3400, 0.94}, {0.55, 0.060, 8800, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.4; s.steep = 1.1; s.crackle = 0.6;
        s.inLevel = 0.51; s.mass = 1530; s.vmax = 296; s.gears = 8; s.spread = 5.2; s.shiftTime = 0.08;
        s.grip = 1.15; s.pedalTime = 0.18; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::DCT;
        s.airHz = 4699; s.exNoise = 1.51; s.ductLen = 0.40; s.mechLevel = 0.19;
    });


    add("Honda B16B Type R", "1.6 L DOHC VTEC, Integra Type R, 8700 rpm", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.50, 0.56, 0.53, 0.59});
        s.litres = 1.6; s.boreStroke = 1.08; s.compression = 11.0; s.idle = 900; s.redline = 8700; s.inertia = 0.095;
        s.breath = 1.18; s.evo = 122; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.035; s.vtecAt = 5800;
        s.headerDia = 0.040; s.runnerLen = 0.38; s.plenum = 2.6;
        s.exhaust = {{1.15, 0.050, 9000, 0.98}, {0.30, 0.110, 4200, 0.94}, {0.40, 0.050, 9000, 0.98}};
        s.steep = 1.15; s.crackle = 0.3; s.inLevel = 0.50;
        s.mass = 1070; s.vmax = 232; s.gears = 5; s.spread = 4.6; s.shiftTime = 0.22;
        s.grip = 0.95; s.drive = Drive::Front; s.pedalTime = 0.14; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 4600; s.exNoise = 0.8; s.ductLen = 0.50; s.mechLevel = 0.13;
    });

    add("Honda K24 Tuned", "2.4 L frank, cams and ITBs, the street K-swap", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.58, 0.64, 0.61, 0.67});
        s.litres = 2.4; s.boreStroke = 1.12; s.compression = 12.3; s.idle = 850; s.redline = 8300; s.inertia = 0.13;
        s.breath = 1.22; s.evo = 118; s.evc = 388; s.ivo = 334; s.ivc = 604; s.burnVar = 0.045; s.vtecAt = 5500;
        s.headerDia = 0.044; s.runnerLen = 0.17; s.plenum = 2.0;
        s.exhaust = {{0.85, 0.055, 9000, 0.98}, {0.25, 0.120, 3800, 0.93}, {0.35, 0.055, 9000, 0.98}};
        s.steep = 1.25; s.crackle = 0.5; s.inLevel = 0.62;
        s.mass = 1240; s.vmax = 248; s.gears = 6; s.spread = 4.5; s.shiftTime = 0.20;
        s.grip = 1.02; s.drive = Drive::Front; s.pedalTime = 0.13; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5200; s.exNoise = 1.05; s.ductLen = 0.27; s.mechLevel = 0.16;
    });

    add("Honda J35 V6", "3.5 L single-cam V6, the Accord hammer", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.56, 0.62, 0.58, 0.65, 0.60, 0.66});
        s.litres = 3.5; s.boreStroke = 1.02; s.compression = 10.5; s.idle = 750; s.redline = 6900; s.inertia = 0.17;
        s.breath = 1.08; s.evo = 122; s.evc = 382; s.ivo = 340; s.ivc = 600; s.burnVar = 0.04; s.vtecAt = 5000;
        s.headerDia = 0.044;
        s.exhaust = {{0.80, 0.060, 9000, 0.97}, {0.35, 0.130, 3800, 0.94}, {0.45, 0.056, 9000, 0.97}};
        s.crossAfter = 1; s.crossMix = 0.35; s.steep = 1.0; s.crackle = 0.3;
        s.inLevel = 0.55; s.mass = 1520; s.vmax = 252; s.gears = 5; s.shiftTime = 0.26;
        s.grip = 0.95; s.drive = Drive::Front; s.pedalTime = 0.18; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Auto;
        s.airHz = 5400; s.exNoise = 1.0; s.ductLen = 0.38; s.mechLevel = 0.20;
    });

    add("Honda H22A Prelude", "2.2 L DOHC VTEC, third cam lobe at 4800", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.54, 0.60, 0.57, 0.63});
        s.litres = 2.2; s.boreStroke = 1.14; s.compression = 10.6; s.idle = 800; s.redline = 7600; s.inertia = 0.12;
        s.breath = 1.12; s.evo = 124; s.evc = 382; s.ivo = 342; s.ivc = 600; s.burnVar = 0.04; s.vtecAt = 4800;
        s.headerDia = 0.042; s.runnerLen = 0.44; s.plenum = 3.4;
        s.exhaust = {{1.00, 0.052, 9000, 0.98}, {0.30, 0.115, 4000, 0.94}, {0.40, 0.052, 9000, 0.98}};
        s.steep = 1.1; s.crackle = 0.35; s.inLevel = 0.52;
        s.mass = 1340; s.vmax = 240; s.gears = 5; s.spread = 4.4; s.shiftTime = 0.24;
        s.grip = 0.95; s.drive = Drive::Front; s.pedalTime = 0.15; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 4800; s.exNoise = 0.85; s.ductLen = 0.40; s.mechLevel = 0.15;
    });

    add("Honda F22C Turbo", "2.2 L S2000, homebuilt turbo at 8100", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.58, 0.64, 0.61, 0.67});
        s.litres = 2.2; s.boreStroke = 0.95; s.compression = 9.0; s.idle = 850; s.redline = 8100; s.inertia = 0.115;
        s.breath = 1.15; s.evo = 122; s.evc = 384; s.ivo = 340; s.ivc = 600; s.burnVar = 0.04; s.vtecAt = 6000;
        s.headerDia = 0.044;
        s.exhaust = {{0.15, 0.050, 3000, 0.80}, {1.45, 0.070, 7200, 0.97}, {0.40, 0.140, 2700, 0.93}, {0.45, 0.070, 7200, 0.97}};
        s.steep = 1.2; s.crackle = 0.65;
        s.blown = Blown::Turbo; s.boostBar = 1.0; s.spool = 0.8; s.whistle = 1.15; s.bov = Valve::BlowOff;
        s.inLevel = 0.58; s.mass = 1320; s.vmax = 262; s.gears = 6; s.spread = 4.3; s.shiftTime = 0.22;
        s.grip = 1.05; s.pedalTime = 0.14; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 6000; s.exNoise = 1.15; s.ductLen = 0.34; s.mechLevel = 0.16;
    });

    add("Cammed Big-Block V8", "7.4 L 454, big cam lope, side-exit bark", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.70, 0.86, 0.64, 0.92, 0.78, 0.68, 0.95, 0.74});
        s.litres = 7.4; s.boreStroke = 1.08; s.compression = 10.8; s.idle = 650; s.redline = 6300; s.inertia = 0.46;
        s.breath = 1.18; s.evo = 112; s.evc = 392; s.ivo = 330; s.ivc = 606; s.burnVar = 0.06;
        s.headerDia = 0.050; s.runnerLen = 0.28;
        s.exhaust = {{0.95, 0.068, 9000, 0.98}, {0.45, 0.150, 3400, 0.94}, {0.50, 0.064, 9000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.5; s.steep = 1.3; s.crackle = 0.5;
        s.inLevel = 0.52; s.mass = 1780; s.vmax = 272; s.gears = 4; s.spread = 3.4; s.shiftTime = 0.30;
        s.grip = 0.95; s.pedalTime = 0.18;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5600; s.exNoise = 1.35; s.ductLen = 0.40; s.mechLevel = 0.22;
    });

    add("Procharged Coyote", "5.0 L Coyote, centrifugal blower, 7600 rpm", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.63, 0.77, 0.66, 0.84, 0.72, 0.60, 0.89, 0.70});
        s.litres = 5.0; s.boreStroke = 0.93; s.compression = 10.5; s.idle = 750; s.redline = 7600; s.inertia = 0.30;
        s.breath = 1.15; s.evo = 120; s.evc = 386; s.ivo = 338; s.ivc = 602; s.burnVar = 0.04;
        s.headerDia = 0.048; s.runnerLen = 0.24; s.plenum = 3.2;
        s.exhaust = {{0.85, 0.060, 9000, 0.98}, {0.30, 0.130, 3600, 0.94}, {0.45, 0.058, 9000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.45; s.steep = 1.25; s.crackle = 0.55;
        s.blown = Blown::Centrifugal; s.boostBar = 0.75; s.spool = 0.7; s.whistle = 1.25;
        s.inLevel = 0.60; s.mass = 1660; s.vmax = 290; s.gears = 6; s.spread = 4.6; s.shiftTime = 0.20;
        s.grip = 1.02; s.pedalTime = 0.15; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 6200; s.exNoise = 1.2; s.ductLen = 0.36; s.mechLevel = 0.20;
    });

    add("Turbo LS 5.3 Street", "5.3 L junkyard LS, single turbo, no BOV", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.66, 0.80, 0.70, 0.88, 0.76, 0.65, 0.92, 0.74});
        s.litres = 5.3; s.boreStroke = 1.0; s.compression = 9.3; s.idle = 700; s.redline = 6900; s.inertia = 0.34;
        s.breath = 1.12; s.evo = 118; s.evc = 388; s.ivo = 336; s.ivc = 600; s.burnVar = 0.05;
        s.headerDia = 0.050;
        s.exhaust = {{0.16, 0.060, 2800, 0.80}, {1.50, 0.085, 7000, 0.97}, {0.45, 0.160, 2600, 0.94}, {0.50, 0.080, 7000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.4; s.steep = 1.3; s.crackle = 0.7;
        s.blown = Blown::Turbo; s.boostBar = 1.1; s.spool = 0.95; s.whistle = 1.1; s.bov = Valve::Flutter;
        s.inLevel = 0.55; s.mass = 1720; s.vmax = 278; s.gears = 6; s.spread = 4.8; s.shiftTime = 0.26;
        s.grip = 1.0; s.pedalTime = 0.17; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5800; s.exNoise = 1.45; s.ductLen = 0.42; s.mechLevel = 0.21;
    });

    add("Hellcat Redeye Tuned", "6.2 L pulley and E85 tune, 700 hp of pops", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.72, 0.85, 0.75, 0.90, 0.80, 0.70, 0.94, 0.78});
        s.litres = 6.2; s.boreStroke = 1.09; s.compression = 9.6; s.idle = 680; s.redline = 7000; s.inertia = 0.40;
        s.breath = 1.18; s.evo = 114; s.evc = 390; s.ivo = 332; s.ivc = 602; s.burnVar = 0.045;
        s.headerDia = 0.054; s.runnerLen = 0.20; s.plenum = 3.8;
        s.exhaust = {{0.80, 0.075, 9500, 0.98}, {0.40, 0.155, 3000, 0.94}, {0.50, 0.070, 9500, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.5; s.steep = 1.4; s.crackle = 0.85;
        s.blown = Blown::Roots; s.boostBar = 1.55; s.whistle = 1.35;
        s.inLevel = 0.66; s.mass = 2010; s.vmax = 330; s.gears = 8; s.spread = 5.4; s.shiftTime = 0.14;
        s.grip = 1.08; s.pedalTime = 0.16; s.limitStyle = Limit::Fuel;
        s.gearbox = Gearbox::Auto;
        s.airHz = 6600; s.exNoise = 1.6; s.ductLen = 0.34; s.mechLevel = 0.24;
    });

    add("Supercharged 440", "7.2 L big-block Magnum, roots-blown street torque", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.72, 0.88, 0.66, 0.95, 0.80, 0.70, 0.98, 0.76});
        s.litres = 7.2; s.boreStroke = 1.12; s.compression = 9.0; s.idle = 650; s.redline = 6100; s.inertia = 0.48;
        s.breath = 1.12; s.evo = 112; s.evc = 394; s.ivo = 330; s.ivc = 606; s.burnVar = 0.055;
        s.headerDia = 0.052;
        s.exhaust = {{0.90, 0.072, 9000, 0.98}, {0.45, 0.155, 3300, 0.94}, {0.50, 0.066, 9000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.45; s.steep = 1.35; s.crackle = 0.45;
        s.blown = Blown::Roots; s.boostBar = 0.85; s.whistle = 1.15;
        s.inLevel = 0.55; s.mass = 1820; s.vmax = 265; s.gears = 4; s.spread = 3.3; s.shiftTime = 0.30;
        s.grip = 0.95; s.pedalTime = 0.18;
        s.gearbox = Gearbox::Manual;
        s.airHz = 5400; s.exNoise = 1.4; s.ductLen = 0.40; s.mechLevel = 0.23;
    });

    // Native street families: append only, so every existing engine ID and render is stable.
    auto native = [&](int templateId, const char* name, const char* blurb, const std::function<void(EngineSpec&)>& tune) {
        EngineSpec s = list[templateId]; s.name = name; s.blurb = blurb; s.physical = true; s.modern = true;
        s.finalRatios.clear(); s.torqueCurve.clear(); s.ratios.clear(); s.finalDrive = 3.7; s.tire = 2.0; s.transfer = 1; s.transferIncluded = false;
        s.limiterHz = 16; s.limiterDuty = 0.65; s.limiterDrop = 0.022; s.rattle = 0.4; s.drone = 0.3;
        tune(s); if (s.bore > 0 && s.stroke > 0) s.boreStroke = s.bore / s.stroke;
        if (s.engineCode == "LSX 454" || s.engineCode == "LS1" || s.engineCode == "LM7") {
            const int banks[] = {0, 1, 0, 1, 1, 0, 1, 0}; for (int c = 0; c < 8 && c < static_cast<int>(s.cyl.size()); ++c) s.cyl[c].bank = banks[c];
        }
        if (s.engineCode == "6.7 Scorpion") {
            const int banks[] = {0, 0, 1, 0, 1, 1, 0, 1}; for (int c = 0; c < 8 && c < static_cast<int>(s.cyl.size()); ++c) s.cyl[c].bank = banks[c];
        }
        if (s.ratios.empty()) s.ratios = {3.5, 2.2, 1.55, 1.18, 1.0, 0.78};
        s.gears = static_cast<int>(s.ratios.size());
        if (s.engineCode == "2JZ-GE") s.blown = Blown::None;
        if (s.engineCode == "6BT / 12V") s.modern = false;
        if (s.torqueCurve.empty() && s.torqueNm > 0) {
            s.torqueCurve = {{s.idle, s.torqueNm * 0.40}, {s.torqueRpm * 0.60, s.torqueNm * 0.83}, {s.torqueRpm, s.torqueNm},
                             {s.powerRpm > 0 ? s.powerRpm : s.redline * 0.86, s.powerHp > 0 ? s.powerHp * 745.7 / (2 * PI * (s.powerRpm > 0 ? s.powerRpm : s.redline * 0.86) / 60) : s.torqueNm * 0.90},
                             {s.redline, s.torqueNm * 0.74}};
        }
        list.push_back(s);
    };
    auto dimensions = [](EngineSpec& s, double l, double b, double st, double c, double idle, double red, double hp, double hpR, double tq, double tqR) {
        s.litres = l; s.bore = b; s.stroke = st; s.compression = c; s.idle = idle; s.redline = red; s.powerHp = hp; s.powerRpm = hpR; s.torqueNm = tq; s.torqueRpm = tqR;
    };
    auto trans = [](EngineSpec& s, std::initializer_list<double> r, double f, double tire, Gearbox g, double time, const char* code) {
        s.ratios = r; s.finalDrive = f; s.tire = tire; s.gearbox = g; s.shiftTime = time; s.converter = g == Gearbox::Auto; s.gearboxCode = code;
    };
    auto pipes = [](EngineSpec& s, double factor, double dia, double noise) {
        for (auto& p : s.exhaust) { p.len *= factor; p.dia *= dia; } for (auto& c : s.cyl) c.headerLen *= factor; s.exNoise = noise;
    };
    native(10, "Subaru EJ257 STI", "2.457 L boxer, unequal headers, 300 hp / 407 Nm", [&](EngineSpec& s) {
        dimensions(s, 2.457, 99.5, 79, 8.2, 750, 7000, 300, 6000, 407, 4000); s.engineCode = "EJ257"; s.firingOrder = "1-3-2-4"; s.induction = "single turbo, intercooler"; s.exhaustCharacter = "unequal-length boxer rumble, flutter";
        s.cyl = layout({0, 180, 360, 540}, {0, 1, 0, 1}, {0.30, 0.74, 0.32, 0.77}); s.blown = Blown::Turbo; s.boostBar = 0.95; s.spool = 0.8; s.bov = Valve::Flutter; s.drive = Drive::All; s.crackle = 0.65; s.burnVar = 0.055; s.limiterHz = 18; s.limitStyle = Limit::Fuel; pipes(s, 1.08, 1.02, 1.18);
        trans(s, {3.636, 2.375, 1.761, 1.346, 0.971, 0.756}, 3.900, 2.04, Gearbox::Manual, 0.25, "TY856 6MT");
    });
    native(44, "Audi APB Biturbo", "2.671 L 90-degree V6, twin K03, 250 hp / 350 Nm", [&](EngineSpec& s) {
        dimensions(s, 2.671, 81, 86.4, 9.3, 750, 6800, 250, 5800, 350, 1850); s.engineCode = "APB"; s.firingOrder = "1-4-3-6-2-5"; s.induction = "parallel K03 turbos, intercoolers"; s.exhaustCharacter = "raspy compact V6, twin turbo whistle";
        s.cyl = layout({0, 120, 240, 360, 480, 600}, {0, 1, 0, 1, 0, 1}, {0.36, 0.52, 0.40, 0.56, 0.39, 0.54}); s.blown = Blown::Turbo; s.boostBar = 0.75; s.spool = 0.62; s.bov = Valve::Recirc; s.drive = Drive::All; s.crackle = 0.45; s.limitStyle = Limit::Fuel; pipes(s, 1.12, 1.03, 1.13);
        trans(s, {3.500, 1.889, 1.231, 0.967, 0.806, 0.684}, 4.111, 2.02, Gearbox::Manual, 0.24, "01E 6MT");
    });
    native(44, "Nissan VG30DETT", "2.960 L V6, parallel twins, 300 hp / 384 Nm", [&](EngineSpec& s) {
        dimensions(s, 2.960, 87, 83, 8.5, 750, 7000, 300, 6400, 384, 3600); s.engineCode = "VG30DETT"; s.firingOrder = "1-2-3-4-5-6"; s.induction = "parallel twins, twin intercoolers"; s.exhaustCharacter = "smooth V6, twin spool and a metallic rasp";
        s.cyl = layout(even(6), {0, 1, 0, 1, 0, 1}, {0.42, 0.55, 0.44, 0.57, 0.43, 0.56}); s.blown = Blown::Turbo; s.boostBar = 0.8; s.spool = 0.9; s.bov = Valve::Recirc; s.limitStyle = Limit::Fuel; pipes(s, 1.06, 1.08, 1.08);
        trans(s, {3.214, 1.925, 1.302, 1.0, 0.752}, 3.692, 2.00, Gearbox::Manual, 0.26, "RS5R30A 5MT");
    });
    native(44, "Toyota 2GR-FE", "3.456 L 60-degree V6, 268 hp / 336 Nm", [&](EngineSpec& s) {
        dimensions(s, 3.456, 94, 83, 10.8, 700, 6500, 268, 6200, 336, 4700); s.engineCode = "2GR-FE"; s.firingOrder = "1-2-3-4-5-6"; s.induction = "naturally aspirated, port injection; turbo build optional"; s.exhaustCharacter = "smooth low V6, restrained exhaust, front-drive drone";
        s.cyl = layout(even(6), {0, 1, 0, 1, 0, 1}, {0.48, 0.50, 0.47, 0.52, 0.49, 0.51}); s.blown = Blown::None; s.vvt = 35; s.drive = Drive::Front; s.crackle = 0.15; s.limitStyle = Limit::Soft; s.limiterHz = 11; pipes(s, 1.14, 0.95, 0.92);
        trans(s, {3.300, 1.900, 1.420, 1.000, 0.713, 0.609}, 3.685, 2.04, Gearbox::Auto, 0.30, "U660E 6AT"); s.converterStall = 2250;
    });
    native(41, "Duramax LBZ", "6.599 L V8 diesel, VGT, 360 hp / 881 Nm", [&](EngineSpec& s) {
        dimensions(s, 6.599, 103, 99, 16.8, 700, 3250, 360, 3200, 881, 1600); s.engineCode = "LBZ"; s.firingOrder = "1-2-7-8-4-5-6-3"; s.induction = "Garrett VGT, common rail"; s.exhaustCharacter = "deep diesel clatter, VGT whistle, truck resonance";
        s.cyl = layout({0, 90, 180, 270, 360, 450, 540, 630}, {0, 1, 0, 1, 0, 1, 0, 1}, {0.45, 0.56, 0.46, 0.58, 0.47, 0.55, 0.48, 0.57}); s.blown = Blown::Turbo; s.boostBar = 1.3; s.spool = 1.25; s.whistle = 1.8; s.limitStyle = Limit::Fuel; s.limiterHz = 8; s.rattle = 0.8; pipes(s, 1.25, 1.12, 0.85);
        trans(s, {3.094, 1.809, 1.406, 1.000, 0.711, 0.614}, 3.73, 2.40, Gearbox::Auto, 0.32, "Allison 1000 6AT"); s.converterStall = 1700;
    });
    native(84, "Honda J32A2 TL", "3.210 L SOHC VTEC, 260 hp / 315 Nm", [&](EngineSpec& s) {
        dimensions(s, 3.210, 89, 86, 10.5, 750, 7000, 260, 6200, 315, 4500); s.engineCode = "J32A2"; s.firingOrder = "1-4-2-5-3-6"; s.induction = "naturally aspirated, SOHC VTEC"; s.exhaustCharacter = "single-cam V6, hard VTEC transition";
        s.cyl = layout(even(6), {0, 1, 0, 1, 0, 1}, {0.42, 0.48, 0.44, 0.50, 0.43, 0.49}); s.vtecAt = 4800; s.limitStyle = Limit::Fuel; s.drive = Drive::Front; pipes(s, 0.95, 1.04, 1.14);
        trans(s, {3.933, 2.478, 1.700, 1.250, 0.975, 0.770}, 3.285, 2.00, Gearbox::Manual, 0.24, "6MT Type-S");
    });
    native(84, "Honda J35Z2 Accord", "3.471 L SOHC i-VTEC, 271 hp / 344 Nm", [&](EngineSpec& s) {
        dimensions(s, 3.471, 89, 93, 10.5, 750, 6900, 271, 6200, 344, 5000); s.engineCode = "J35Z2"; s.firingOrder = "1-4-2-5-3-6"; s.induction = "naturally aspirated, SOHC i-VTEC"; s.exhaustCharacter = "deeper J-series V6, low cabin drone";
        s.cyl = layout(even(6), {0, 1, 0, 1, 0, 1}, {0.50, 0.55, 0.51, 0.57, 0.52, 0.56}); s.vtecAt = 4900; s.drive = Drive::Front; s.limitStyle = Limit::Fuel; s.rattle = 0.65; pipes(s, 1.12, 1.06, 1.18);
        trans(s, {3.933, 2.478, 1.700, 1.250, 0.976, 0.771}, 3.550, 2.04, Gearbox::Manual, 0.25, "Accord V6 6MT");
    });
    native(74, "Honda K20A2", "1.998 L i-VTEC, 200 hp / 193 Nm", [&](EngineSpec& s) {
        dimensions(s, 1.998, 86, 86, 11.0, 750, 8200, 200, 7400, 193, 6000); s.engineCode = "K20A2"; s.firingOrder = "1-3-4-2"; s.induction = "naturally aspirated, i-VTEC"; s.exhaustCharacter = "crisp K-series intake, high-cam scream";
        s.cyl = layout(even(4), {0}, {0.32, 0.39, 0.34, 0.42}); s.blown = Blown::None; s.vtecAt = 5800; s.limitStyle = Limit::Fuel; s.drive = Drive::Front; s.crackle = 0.30; pipes(s, 0.92, 1.02, 0.88);
        trans(s, {3.266, 2.130, 1.517, 1.147, 0.921, 0.738}, 4.389, 1.94, Gearbox::Manual, 0.20, "X2M5 6MT");
    });
    native(83, "Honda K24A2", "2.354 L i-VTEC, 200 hp / 225 Nm", [&](EngineSpec& s) {
        dimensions(s, 2.354, 87, 99, 10.5, 750, 7600, 200, 6800, 225, 4500); s.engineCode = "K24A2"; s.firingOrder = "1-3-4-2"; s.induction = "naturally aspirated, i-VTEC"; s.exhaustCharacter = "torquey K-series, intake honk, midrange drone";
        s.cyl = layout(even(4), {0}, {0.40, 0.46, 0.43, 0.49}); s.blown = Blown::None; s.vtecAt = 6000; s.limitStyle = Limit::Fuel; s.drive = Drive::Front; s.rattle = 0.55; pipes(s, 1.06, 1.04, 0.96);
        trans(s, {3.266, 1.880, 1.354, 1.027, 0.825, 0.659}, 4.764, 1.94, Gearbox::Manual, 0.22, "ASU5 6MT");
    });
    native(74, "Honda K20A Type R", "1.998 L JDM i-VTEC, 220 PS / 206 Nm", [&](EngineSpec& s) {
        dimensions(s, 1.998, 86, 86, 11.5, 750, 8600, 220, 8000, 206, 7000); s.engineCode = "K20A (DC5)"; s.firingOrder = "1-3-4-2"; s.induction = "naturally aspirated, i-VTEC"; s.exhaustCharacter = "sharp JDM high-cam wail, close-ratio gearbox";
        s.cyl = layout(even(4), {0}, {0.31, 0.38, 0.33, 0.41}); s.blown = Blown::None; s.vtecAt = 6200; s.limitStyle = Limit::Fuel; s.drive = Drive::Front; s.crackle = 0.28; pipes(s, 0.88, 1.02, 0.94);
        trans(s, {3.266, 2.130, 1.517, 1.212, 0.972, 0.780}, 4.764, 1.95, Gearbox::Manual, 0.18, "Y2M3 6MT");
    });
    native(89, "Chevrolet LSX 454", "7.4 L LSX crate V8, turbo street build", [&](EngineSpec& s) {
        dimensions(s, 7.441, 104.8, 108, 9.0, 700, 6900, 700, 6300, 850, 4500); s.engineCode = "LSX 454"; s.firingOrder = "1-8-7-2-6-5-4-3"; s.induction = "single turbo; build-dependent boost"; s.exhaustCharacter = "deep large-displacement LS, open headers";
        s.cyl = layout(even(8), {0, 1, 0, 1, 0, 1, 0, 1}, {0.70, 0.86, 0.75, 0.93, 0.73, 0.88, 0.77, 0.95}); s.inertia = 0.40; s.boostBar = 1.6; s.crackle = 0.75; pipes(s, 1.14, 1.12, 1.42);
        trans(s, {2.660, 1.780, 1.300, 1.000, 0.740, 0.500}, 3.73, 2.08, Gearbox::Manual, 0.22, "T56 6MT");
    });
    native(3, "Lamborghini 5.2 V10", "5.204 L odd-fire V10, 610 PS / 560 Nm", [&](EngineSpec& s) {
        dimensions(s, 5.204, 84.5, 92.8, 12.7, 900, 8700, 610, 8250, 560, 6500); s.engineCode = "5.2 FSI / LP610"; s.firingOrder = "1-6-5-10-2-7-3-8-4-9"; s.induction = "naturally aspirated; UGR twin turbo variant"; s.exhaustCharacter = "odd-fire 54/90, metallic scream, valved exhaust";
        s.cyl = layout({0, 54, 144, 198, 288, 342, 432, 486, 576, 630}, {0, 1, 0, 1, 0, 1, 0, 1, 0, 1}, {0.51, 0.58, 0.53, 0.61, 0.52, 0.59, 0.54, 0.62, 0.53, 0.60}); s.drive = Drive::All; s.limitStyle = Limit::Fuel; s.limiterHz = 23; s.crackle = 0.70; pipes(s, 0.98, 1.02, 1.65);
        trans(s, {3.13, 2.59, 1.96, 1.24, 0.98, 0.98, 0.84}, 4.89, 2.17, Gearbox::DCT, 0.08, "LDF 7DCT"); s.finalRatios = {4.89, 3.94, 3.94, 4.89, 4.89, 3.94, 3.94}; s.transfer = 1.06; s.transferIncluded = true; s.launchCtl = true; s.launchTarget = 4500;
    });
    native(3, "Audi R8 5.2 V10", "5.204 L FSI V10, 525 PS / 530 Nm", [&](EngineSpec& s) {
        dimensions(s, 5.204, 84.5, 92.8, 12.5, 850, 8700, 525, 8000, 530, 6500); s.engineCode = "BUJ / CTYA"; s.firingOrder = "1-6-5-10-2-7-3-8-4-9"; s.induction = "naturally aspirated; UGR twin turbo variant"; s.exhaustCharacter = "odd-fire V10, smoother R8 exhaust and flaps";
        s.cyl = layout({0, 54, 144, 198, 288, 342, 432, 486, 576, 630}, {0, 1, 0, 1, 0, 1, 0, 1, 0, 1}, {0.57, 0.61, 0.58, 0.64, 0.59, 0.62, 0.60, 0.65, 0.59, 0.63}); s.drive = Drive::All; s.limitStyle = Limit::Fuel; s.limiterHz = 21; s.crackle = 0.55; pipes(s, 1.08, 0.98, 1.35);
        trans(s, {3.133, 2.588, 1.880, 1.140, 0.898, 0.884, 0.653}, 4.458, 2.10, Gearbox::DCT, 0.09, "DL800 7DCT"); s.finalRatios = {4.458, 3.588, 3.588, 4.458, 4.458, 3.588, 3.588}; s.launchCtl = true; s.launchTarget = 4500;
    });
    native(73, "Mitsubishi 4G63 DSM", "1.997 L cast-iron turbo four, Eclipse GSX", [&](EngineSpec& s) {
        dimensions(s, 1.997, 85, 88, 8.5, 750, 7200, 210, 6000, 290, 3000); s.engineCode = "4G63T DSM"; s.firingOrder = "1-3-4-2"; s.induction = "single turbo, intercooler"; s.exhaustCharacter = "cast-iron four, turbo chatter, raw exhaust";
        s.cyl = layout(even(4), {0}, {0.35, 0.48, 0.39, 0.53}); s.drive = Drive::All; s.boostBar = 0.8; s.bov = Valve::Recirc; s.limitStyle = Limit::Fuel; pipes(s, 1.08, 1.02, 1.05);
        trans(s, {3.083, 1.684, 1.115, 0.833, 0.666}, 4.929, 1.99, Gearbox::Manual, 0.25, "W5M33 AWD 5MT"); s.transfer = 1.090; s.transferIncluded = true;
    });
    native(73, "4G63 MIVEC Evo IX", "1.997 L Evo IX, 286 hp / 392 Nm", [&](EngineSpec& s) {
        dimensions(s, 1.997, 85, 88, 8.8, 750, 7500, 286, 6500, 392, 3500); s.engineCode = "4G63 MIVEC"; s.firingOrder = "1-3-4-2"; s.induction = "single turbo, MIVEC"; s.exhaustCharacter = "aggressive four, turbo flutter, Evo exhaust";
        s.vvt = 25; s.drive = Drive::All; s.limitStyle = Limit::Fuel; s.limiterHz = 20; pipes(s, 0.97, 1.06, 1.16);
        trans(s, {2.785, 1.950, 1.444, 1.096, 0.761}, 4.529, 2.02, Gearbox::Manual, 0.24, "W5M51 5MT");
    });
    native(72, "SR20DET Redtop", "1.998 L S13/180SX, 205 PS / 275 Nm", [&](EngineSpec& s) {
        dimensions(s, 1.998, 86, 86, 8.5, 750, 7200, 205, 6000, 275, 4000); s.engineCode = "SR20DET Redtop"; s.firingOrder = "1-3-4-2"; s.induction = "single turbo, T25"; s.exhaustCharacter = "raw SR chatter and blow-off flutter";
        s.cyl = layout(even(4), {0}, {0.40, 0.49, 0.43, 0.52}); s.bov = Valve::Flutter; s.boostBar = 0.75; s.limitStyle = Limit::Fuel; pipes(s, 1.08, 1.02, 1.02);
        trans(s, {3.321, 1.902, 1.308, 1.000, 0.759}, 4.083, 1.96, Gearbox::Manual, 0.25, "FS5W71C 5MT");
    });
    native(89, "Chevrolet LS1 5.7", "5.665 L Gen III V8, 350 hp / 365 lb-ft", [&](EngineSpec& s) {
        dimensions(s, 5.665, 99, 92, 10.1, 700, 6500, 350, 5600, 495, 4400); s.engineCode = "LS1"; s.firingOrder = "1-8-7-2-6-5-4-3"; s.induction = "naturally aspirated; street turbo optional"; s.exhaustCharacter = "deep Aussie LS burble, open exhaust";
        s.cyl = layout(even(8), {0, 1, 0, 1, 0, 1, 0, 1}, {0.64, 0.78, 0.68, 0.83, 0.66, 0.81, 0.70, 0.85}); s.blown = Blown::None; s.crackle = 0.55; pipes(s, 1.06, 1.04, 1.18);
        trans(s, {2.66, 1.78, 1.30, 1.00, 0.74, 0.50}, 3.46, 2.05, Gearbox::Manual, 0.25, "T56 6MT");
    });
    native(44, "Nissan VQ35DE", "3.498 L 350Z V6, 287 hp / 371 Nm", [&](EngineSpec& s) {
        dimensions(s, 3.498, 95.5, 81.4, 10.3, 750, 7000, 287, 6200, 371, 4800); s.engineCode = "VQ35DE"; s.firingOrder = "1-2-3-4-5-6"; s.induction = "naturally aspirated, variable intake"; s.exhaustCharacter = "smooth VQ six, metallic high-RPM rasp";
        s.cyl = layout(even(6), {0, 1, 0, 1, 0, 1}, {0.43, 0.48, 0.45, 0.51, 0.44, 0.50}); s.limitStyle = Limit::Soft; s.limiterHz = 13; pipes(s, 0.98, 1.03, 1.05);
        trans(s, {3.794, 2.324, 1.624, 1.271, 1.000, 0.794}, 3.538, 2.02, Gearbox::Manual, 0.23, "CD009 6MT");
    });
    native(40, "Cummins 6BT 12V", "5.883 L mechanical inline-six, 160 hp / 400 lb-ft", [&](EngineSpec& s) {
        dimensions(s, 5.883, 102, 120, 17.5, 700, 3200, 160, 2500, 542, 1700); s.engineCode = "6BT / 12V"; s.firingOrder = "1-5-3-6-2-4"; s.induction = "mechanical P7100, single turbo"; s.exhaustCharacter = "12-valve clack, turbo whistle, diesel bark";
        s.cyl = layout(even(6), {0}, {0.42, 0.51, 0.44, 0.54, 0.45, 0.53}); s.boostBar = 1.2; s.spool = 1.8; s.whistle = 1.75; s.limiterHz = 7; s.rattle = 0.9; pipes(s, 1.30, 1.13, 0.76);
        trans(s, {5.61, 3.04, 1.67, 1.00, 0.73}, 3.54, 2.38, Gearbox::Manual, 0.35, "NV4500 5MT");
    });
    native(41, "Ford 6.7 Scorpion", "6.7 L Power Stroke V8 diesel, VGT", [&](EngineSpec& s) {
        dimensions(s, 6.7, 99, 108, 16.2, 650, 4000, 400, 2800, 1085, 1600); s.engineCode = "6.7 Scorpion"; s.firingOrder = "1-3-7-2-6-5-4-8"; s.induction = "single VGT, common rail"; s.exhaustCharacter = "deep V8 diesel, turbo whistle, tow-rig drone";
        s.cyl = layout(even(8), {0, 1, 0, 1, 0, 1, 0, 1}, {0.42, 0.51, 0.44, 0.53, 0.43, 0.52, 0.45, 0.54}); s.limiterHz = 9; s.rattle = 0.8; pipes(s, 1.20, 1.08, 0.78);
        trans(s, {3.97, 2.32, 1.52, 1.15, 0.86, 0.67}, 3.55, 2.42, Gearbox::Auto, 0.32, "6R140 6AT"); s.converterStall = 1800;
    });
    native(89, "GM LM7 5.3 LS", "5.327 L iron-block LS, 295 hp / 335 lb-ft", [&](EngineSpec& s) {
        dimensions(s, 5.327, 96, 92, 9.5, 700, 6200, 295, 5200, 454, 4000); s.engineCode = "LM7"; s.firingOrder = "1-8-7-2-6-5-4-3"; s.induction = "naturally aspirated; single turbo swap"; s.exhaustCharacter = "iron-block LS rumble, turbo spool";
        s.cyl = layout(even(8), {0, 1, 0, 1, 0, 1, 0, 1}, {0.66, 0.82, 0.70, 0.88, 0.73, 0.84, 0.72, 0.90}); s.blown = Blown::None; s.crackle = 0.60; pipes(s, 1.04, 1.06, 1.22);
        trans(s, {2.66, 1.78, 1.30, 1.00, 0.74, 0.50}, 3.73, 2.04, Gearbox::Manual, 0.25, "T56 6MT");
    });
    native(21, "Toyota 2JZ-GE", "2.997 L naturally aspirated inline-six, 225 hp", [&](EngineSpec& s) {
        dimensions(s, 2.997, 86, 86, 10.0, 700, 7000, 225, 6000, 285, 4800); s.engineCode = "2JZ-GE"; s.firingOrder = "1-5-3-6-2-4"; s.induction = "naturally aspirated, VVT-i on later cars"; s.exhaustCharacter = "smooth inline-six, restrained NA exhaust";
        s.blown = Blown::None; s.bov = Valve::None; s.vvt = 20; s.crackle = 0.25; s.limitStyle = Limit::Fuel; pipes(s, 1.02, 0.97, 0.92);
        trans(s, {3.285, 1.894, 1.275, 1.000, 0.783}, 3.769, 2.02, Gearbox::Manual, 0.25, "W58 5MT");
    });

    for (const auto& c : stockCars) { EngineSpec s = list[stockTemplate(c)]; applyStock(s, c); list.push_back(s); }
    return list;
}
[[maybe_unused]] static std::vector<EngineSpec> makeTunedEngines(const std::vector<EngineSpec>& stock) {
    std::vector<EngineSpec> out;
    for (const auto& t : tunedCars) out.push_back(tunedSpec(stock[t.base < 0 ? -t.base - 1 : carEngineOffset + t.base], t));
    return out;
}

// =============================================================================
//  6. MICROPHONES, SPACE AND MASTERING
// =============================================================================

enum class Mic { Outside = 0, EngineBay = 1, Cabin = 2 };
[[maybe_unused]] static const char* micName(int m) { return m == 0 ? "Outside" : (m == 1 ? "Engine bay" : "Cabin"); }

// The WASI reactor is single-threaded; use plain values where std::atomic<double> is not lock-free.
#if defined(__wasm__)
struct AtomicInt { int v = 0; AtomicInt(int x = 0) : v(x) {} int load() const { return v; } void store(int x) { v = x; } operator int() const { return v; } AtomicInt& operator=(int x) { v = x; return *this; } };
struct AtomicDouble { double v = 0; AtomicDouble(double x = 0) : v(x) {} double load() const { return v; } void store(double x) { v = x; } operator double() const { return v; } AtomicDouble& operator=(double x) { v = x; return *this; } };
#else
using AtomicInt = std::atomic<int>;
using AtomicDouble = std::atomic<double>;
#endif

enum class Place { Open = 0, Street = 1, Tunnel = 2 };
[[maybe_unused]] static const char* placeName(int p) { return p == 0 ? "Open road" : (p == 1 ? "Street" : "Tunnel"); }

class Studio {
public:
    AtomicInt mic{0}, place{0};
    AtomicDouble volume{0.8};
    bool separateLayers = false;  // web only; native and the legacy C ABI keep the original mix

    Studio() {
        const double len[4] = {0.0297, 0.0371, 0.0411, 0.0437};
        for (int i = 0; i < 4; ++i) { fdn[i].init(len[i] * RATE); fl[i] = len[i] * RATE; fdLp[i].set(2600, RATE); }
        ground[0].init(400); ground[1].init(400); centreDelay.init(64);
        slap[0].init(9000); slap[1].init(9000); slapLp[0].set(3200, RATE); slapLp[1].set(3200, RATE);
        for (int c = 0; c < 2; ++c) {
            dcOut[c].set(30, RATE); boom[c].bandpass(95, 0.9, RATE); wall[c].lowpass(620, 0.6, RATE); exLp[c].lowpass(1500, 0.6, RATE);
            exLpO[c].lowpass(2300, 0.6, RATE); shelf[c].lowshelf(140, 3.5, RATE);
        }
        inLp.lowpass(1500, 0.6, RATE); meLp.lowpass(1400, 0.6, RATE); inLpO.lowpass(2800, 0.6, RATE); meLpO.lowpass(1800, 0.6, RATE);
        // half-band low-pass that takes the 96 kHz simulation down to 48 kHz
        double sum = 0;
        for (int i = 0; i < TAPS; ++i) {
            double x = i - (TAPS - 1) / 2.0;
            double h = x == 0 ? 0.46 : std::sin(PI * 0.46 * x) / (PI * x);
            h *= 0.42 - 0.5 * std::cos(2 * PI * i / (TAPS - 1)) + 0.08 * std::cos(4 * PI * i / (TAPS - 1));
            fir[i] = h; sum += h;
        }
        for (double& h : fir) h /= sum;
    }

    void resetWeb() {
        auto clearDelay = [](Delay& d) { std::fill(d.buf.begin(), d.buf.end(), 0.0f); d.w = 0; };
        auto clearBiquad = [](Biquad& b) { b.z1 = b.z2 = 0; };
        for (auto& d : fdn) clearDelay(d);
        for (auto& d : ground) clearDelay(d);
        for (auto& d : slap) clearDelay(d);
        for (auto& f : slapLp) f.z = 0;
        clearDelay(centreDelay);
        for (auto& f : fdLp) f.z = 0;
        for (auto& f : dcOut) f.z = 0;
        for (int c = 0; c < 2; ++c) { clearBiquad(boom[c]); clearBiquad(wall[c]); clearBiquad(exLp[c]); clearBiquad(exLpO[c]); clearBiquad(shelf[c]); clearBiquad(pres[c]); }
        clearBiquad(inLp); clearBiquad(meLp); clearBiquad(inLpO); clearBiquad(meLpO);
        std::memset(hist, 0, sizeof hist); pos = 0; env = 0; gain = 0.3; presDb = 0; airTick = 0; airRng = Rng{}; for (int c = 0; c < 2; ++c) air[c] = airNow[c] = 0; limGain = 1; limPos = 0; limHold = 0; limPeak = 0; std::memset(limHist, 0, sizeof limHist);
    }

    void render(Engine& e, float* out, int frames, double fade0 = 1, double fade1 = 1, float* layers = nullptr) {
        const int m = mic.load();
        const double vol = volume.load();
        const bool withLayers = separateLayers || layers;
        {   // Tone follows load, not just pitch: presence under throttle, hollow on lift-off.
            const Telemetry tm = e.telemetry();
            const double rpmFrac = clampd(tm.rpm / e.spec.redline, 0, 1);
            presDb += (7.0 * clampd(tm.throttle, 0, 1) * (0.25 + 0.75 * rpmFrac) - presDb) * 0.12;
            for (int c = 0; c < 2; ++c) pres[c].highshelf(2400, presDb, RATE);
        }
        for (int n = 0; n < frames; ++n) {
            for (int k = 0; k < 2; ++k) {
                double a, b, c, d; e.step(a, b, c, d);
                hist[0][pos] = a; hist[1][pos] = b; hist[2][pos] = c; hist[3][pos] = d; hist[4][pos] = e.road;
                if (withLayers) hist[5][pos] = e.layerBlower;
                pos = (pos + 1) % TAPS;
            }
            double s[6] = {0, 0, 0, 0, 0, 0};
            for (int i = 0; i < TAPS; ++i) {
                int j = pos + i; if (j >= TAPS) j -= TAPS;
                for (int q = 0; q < (withLayers ? 6 : 5); ++q) s[q] += fir[i] * hist[q][j];
            }
            const double intake = withLayers ? s[2] - s[5] : s[2];
            double L, R, wet, centre, layerCentre;
            if (m == 0) {
                layerCentre = 0.55 * inLpO.run(s[2]) + 0.8 * meLpO.run(s[3]);
                centre = separateLayers ? 0.6 * s[4] : layerCentre + 0.6 * s[4];
                L = 0.72 * exLpO[0].run(s[0]) + 0.30 * s[0] + centre; R = s[1] + centre; wet = 0.07;
            } else if (m == 1) {
                layerCentre = 1.5 * s[2] + 2.6 * s[3];
                centre = separateLayers ? 0.3 * s[4] : layerCentre + 0.3 * s[4];
                L = 0.45 * exLp[0].run(s[0]) + centre; R = centre; wet = 0.10;
            } else {
                layerCentre = 1.2 * inLp.run(s[2]) + 1.2 * meLp.run(s[3]) + 0.10 * s[2];
                centre = separateLayers ? 0.8 * s[4] : layerCentre + 0.8 * s[4];
                L = wall[0].run(s[0]) * 0.85 + 0.05 * s[0] + centre; R = wall[1].run(s[1]) * 0.85 + 0.05 * s[1] + centre;
                L += 0.9 * boom[0].run(L); R += 0.9 * boom[1].run(R); wet = 0.05;
            }
            // The centre content (intake, mechanical, road) reaches the two ears a fraction apart:
            // keep the right ear on an 11-sample delayed copy instead of a cloned sample.
            if (m == 0)      R = 0.72 * exLpO[1].run(s[1]) + 0.30 * s[1] + delayedCentre(centre);
            else if (m == 1) R = 0.45 * exLp[1].run(s[1]) + delayedCentre(centre);
            // reflection off the ground, then a small diffuse space
            ground[0].write(L); ground[1].write(R);
            if (m == 0) { L += 0.30 * ground[0].read(173); R += 0.30 * ground[1].read(191); }
            const int where = place.load();
            if (where) {                                                   // walls: hard slaps that cross from side to side
                const bool tun = where == 2;
                const double sl = slapLp[0].lp(slap[0].read(tun ? 1490 : 3310)), sr = slapLp[1].lp(slap[1].read(tun ? 1730 : 4270));
                slap[0].write(L + sr * (tun ? 0.62 : 0.34)); slap[1].write(R + sl * (tun ? 0.62 : 0.34));
                const double amt = (tun ? 0.55 : 0.42) * (m == 2 ? 0.4 : 1.0);
                L += amt * sr; R += amt * sl; wet = tun ? (m == 2 ? 0.12 : 0.30) : 0.13;
            }
            const double decay = where == 2 ? 0.93 : 0.80;
            double f[4], sum = 0;
            for (int i = 0; i < 4; ++i) { f[i] = fdLp[i].lp(fdn[i].read(fl[i])) * decay; sum += f[i]; }
            for (int i = 0; i < 4; ++i) fdn[i].write((i & 1 ? R : L) * 0.5 + f[i] - 0.5 * sum);
            L += wet * (f[0] + f[2] - f[3]) * 1.4; R += wet * (f[1] + f[3] - f[2]) * 1.4;
            if (m != 2) {   // chest weight + load presence (the cabin already booms)
                if ((airTick++ & 63) == 0) for (double& a : air) a += 0.024 * (airRng.gauss() * 6.5 - a);   // open air shimmers at a few Hz
                L *= 1 + 0.05 * (airNow[0] += 0.002 * (air[0] - airNow[0])); R *= 1 + 0.05 * (airNow[1] += 0.002 * (air[1] - airNow[1]));
                L = pres[0].run(shelf[0].run(L));
                R = pres[1].run(shelf[1].run(R));
            }
            L = dcOut[0].hp(L); R = dcOut[1].hp(R);

            // A recorder's level control: idle stays audible, full throttle does not clip.
            const double pk = 0.5 * (L * L + R * R);
            env += (pk > env ? 0.0009 : 0.00010) * (pk - env);
            const double lvl = std::sqrt(env) + 1e-4;
            const double g = std::pow(lvl / 0.9, -0.38) * 0.205;                // flat out must hit harder than idle
            const double gTo = std::min(lvl < 0.15 ? g * std::pow(lvl / 0.15, -0.45) : g, 4.0);   // but a tiny idle still carries
            gain += (gain > 1.6 * gTo ? 0.006 : gTo < gain ? 0.0010 : 0.0005) * (gTo - gain);
            const double fade = fade0 + (fade1 - fade0) * n / frames;
            L *= gain * vol * fade * 1.15; R *= gain * vol * fade * 1.15;
            if (layers) {
                const double scale = gain * vol * fade * 1.15;
                layers[3 * n] = static_cast<float>(intake * scale);
                layers[3 * n + 1] = static_cast<float>(s[3] * scale);
                layers[3 * n + 2] = static_cast<float>(s[5] * scale);
            }
            // Look-ahead limiter: samples wait 2 ms in a ring, so the gain can be pulled down
            // before a peak arrives instead of flattening it after the fact.
            limHist[0][limPos] = L; limHist[1][limPos] = R;
            const double pkNow = std::max(std::fabs(L), std::fabs(R));
            if (pkNow >= limPeak) { limPeak = pkNow; limHold = LIMN; }
            else if (--limHold <= 0) {                                     // the loudest sample has left the ring: find the next
                limPeak = 0;
                for (int q = 0; q < LIMN; ++q) {
                    const double a = std::max(std::fabs(limHist[0][q]), std::fabs(limHist[1][q]));
                    if (a >= limPeak) { limPeak = a; limHold = (q - limPos + LIMN - 1) % LIMN + 1; }
                }
            }
            const double wantG = limPeak > 0.82 ? 0.82 / limPeak : 1.0;
            limGain += (wantG < limGain ? 0.05 : 0.0004) * (wantG - limGain);
            const int di = (limPos - LIMN + 1 + LIMN) % LIMN;
            const double oL = limHist[0][di] * limGain, oR = limHist[1][di] * limGain;
            limPos = (limPos + 1) % LIMN;
            out[2 * n]     = static_cast<float>(limit(oL));
            out[2 * n + 1] = static_cast<float>(limit(oR));
        }
    }

private:
    static constexpr int TAPS = 95;
    double fir[TAPS]{}, hist[6][TAPS]{};
    int pos = 0;
    Delay fdn[4], ground[2], slap[2];
    double fl[4]{};
    OnePole fdLp[4], dcOut[2], slapLp[2];
    Biquad boom[2], wall[2], exLp[2], exLpO[2], shelf[2], pres[2], inLp, meLp, inLpO, meLpO;
    double env = 0.0, gain = 0.3;
    Rng airRng; double air[2]{}, airNow[2]{}; unsigned airTick = 0;
    double presDb = 0;               // smoothed load-presence gain, set per render() call
    static double limit(double x) {                                           // safety only: clean to 0.88, then rounds off
        const double a = std::fabs(x);
        if (a <= 0.88) return x;
        const double y = 0.88 + 0.11 * std::tanh((a - 0.88) / 0.11);
        return x < 0 ? -y : y;
    }
    double delayedCentre(double x) { centreDelay.write(x); return centreDelay.read(11); }
    static constexpr int LIMN = 128;
    double limHist[2][LIMN]{};
    int limPos = 0, limHold = 0;
    double limPeak = 0;
    double limGain = 1;
    Delay centreDelay;
};

// =============================================================================
//  7. AUTO-DRIVER AND RACE: the demo driver, and the rival with the clock and the lights
// =============================================================================

class AutoDriver {
public:
    void reset() { tp = 0; phase = 0; top = 0; }
    void drive(Engine& e, double dt) {
        const Telemetry tm = e.telemetry();
        const EngineSpec& s = e.spec;
        tp += dt;
        double gas = 0, brk = 0;
        auto next = [&] { ++phase; tp = 0; };
        e.setClutch(0); e.setAutomatic(false);
        if (s.propeller) {                                                       // aircraft run-up
            switch (phase) {
                case 0: gas = 0;                              if (tp > 5)  next(); break;
                case 1: gas = 0.40 * smooth01(tp / 3);        if (tp > 5)  next(); break;
                case 2: gas = 0.40 * (1 - tp);                if (tp > 3)  next(); break;
                case 3: gas = smooth01(tp / 4);               if (tp > 10) next(); break;
                case 4: gas = 0.55;                           if (tp > 4)  next(); break;
                default: gas = 0;                             if (tp > 5) { phase = 0; tp = 0; } break;
            }
            e.setThrottle(gas); e.setBrake(0);
            return;
        }
        if (s.flap) {                                                            // gas, seconds
            static const double act[][2] = {{0, 1.6}, {0.7, 0.25}, {0, 1.1}, {1, 1.3}, {0, 1.4}, {0.45, 0.6}, {0, 0.35}, {0.5, 0.12}, {0, 0.16},
                                            {0.5, 0.12}, {0, 0.16}, {0.6, 0.2}, {0, 1.6}, {1, 3.6}, {0, 1.0}, {0.4, 0.9}, {0, 1.5}};
            const int steps = static_cast<int>(sizeof act / sizeof act[0]);
            if (tp > act[phase % steps][1]) next();
            e.setThrottle(act[phase % steps][0]); e.setBrake(0);
            return;
        }
        const bool canShift = !tm.shifting && tp > 0.35;
        const int  last = std::min(s.diesel ? 6 : 4, s.gears);
        switch (phase) {
            case 0: if (tp > 3.2) next(); break;                                 // start and settle
            case 1: gas = tp < 0.22 ? 0.40 : 0; if (tp > 1.3) next(); break;     // a small blip, then a bigger one
            case 2: gas = tp < 0.34 ? 0.80 : 0; if (tp > 1.6) next(); break;
            case 3:                                                              // up to the limiter and hold it there
                if (top == 0 && (tm.limiter || tp > 3)) top = tp;
                gas = top == 0 || tp < top + 0.65 ? 1.0 : 0;
                if (top > 0 && tp > top + 2.3) { top = 0; next(); e.shift(+1); }
                break;
            case 4:                                                              // brake and gas together: launch control
                gas = tp > 0.35 ? 1.0 : 0; brk = 1.0;
                if (tp > (tm.launch ? 1.5 : 0.55)) next();
                break;
            case 5:                                                              // flat out through the gears
                gas = 1.0;
                if (canShift && tm.gear > 0 && tm.rpm > s.redline * 0.975 && std::fabs(tm.slip) < 0.3) {
                    if (tm.gear < last) { e.shift(+1); tp = 0.36 + 0.001 * tm.gear; } else next();
                }
                if (tp > 9) next();
                break;
            case 6: gas = 0; if (tp > 1.0) { next(); if (tm.gear < s.gears) e.shift(+1); } break;     // lift
            case 7: gas = 0.25; if (tp > 1.8) { next(); e.shift(-1); } break;    // cruise
            case 8:                                                              // drop a gear and go again
                gas = 1.0;
                if (tp > 1.9 || (tp > 0.5 && tm.rpm > s.redline * 0.985)) next();
                break;
            case 9:                                                              // brake hard, down through the gears
                brk = 0.75;
                if (canShift && tm.gear > 1 && e.gearRpm(tm.gear - 1) < s.redline * 0.80) { e.shift(-1); tp = 0.01; }
                if (tm.kmh < 2) { e.neutral(); next(); }
                if (tp > 10) { e.neutral(); next(); }
                break;
            default: brk = 0.5; if (tp > 2.2) { phase = 1; tp = 0; } break;
        }
        e.setThrottle(gas); e.setBrake(brk);
    }
private:
    double tp = 0, top = 0; int phase = 0;
};

// ---- the drag race: lights, launches, two cars and a winner. No sound and no screen here ----

struct RaceMode { const char* name; double metres; int skill; };              // skill: 0 rookie, 1 street, 2 pro, 3 ladder
[[maybe_unused]] static constexpr RaceMode RACE_MODES[] = {
    {"Quarter-mile", 402.336, 1}, {"Ladder", 402.336, 3}, {"Eighth-mile", 201.168, 1}, {"Half-mile", 804.672, 1},
    {"Standing kilometre", 1000, 1}, {"Pro", 402.336, 2}, {"Rookie", 402.336, 0},
};
[[maybe_unused]] static constexpr int RACE_MODE_COUNT = static_cast<int>(sizeof RACE_MODES / sizeof RACE_MODES[0]);

[[maybe_unused]] static bool raceable(const EngineSpec& s) { return !s.propeller && !s.flap && s.gears > 1; }
// A rough quarter-mile time from power, weight and grip: only used to pick a fair rival.
[[maybe_unused]] static double raceEstimate(const EngineSpec& s) {
    const double strokes = s.kind == Kind::FourStroke ? 1 : 2;
    const double hp = s.powerHp > 0 ? s.powerHp : 95 * s.litres * strokes * (1 + 0.8 * s.boostBar) * s.redline * 0.85 / 7023 * (s.diesel ? 0.7 : 1.0);
    return 6.27 * std::cbrt(s.mass * 2.2046 / std::max(hp, 5.0)) + 1.2 / std::max(s.grip, 0.3) - 1.2;
}

enum class Fault { None, Bog, Spin, MissedShift, RedLight, Lift };

// What the rival knows about one car: trims on his own habits. Kept between races.
struct Habits {
    double launch = 1, shift = 0, feet = 0, best = 0; int runs = 0;    // launch revs, shift point, wheelspin allowed, quarter mile
    void tidy() {                                                      // also guards against a damaged save file
        auto fix = [](double& x, double lo, double hi, double plain) { x = std::isfinite(x) ? clampd(x, lo, hi) : plain; };
        fix(launch, 0.5, 2.2, 1); fix(shift, -0.18, 0.03, 0); fix(feet, -0.12, 0.40, 0); fix(best, 0, 99, 0); runs = std::max(0, std::min(runs, 9999));
    }
    double seat() const { return 1 - std::exp(-runs / 25.0); }         // 0 new to the car, 1 knows it
};

// The rival behind the wheel. Nothing here is scripted: feet and hands work late and a little wrong,
// so wheelspin, bogging and missed gears happen when the driver earns them.
class RivalDriver {
public:
    Fault fault = Fault::None;
    double react = 0.3;                                        // seconds after green; below zero is a red light
    Habits known;                                              // set before meet() or line()

    void meet(double skillNow, uint32_t seed) {                // somebody new
        rng.s = seed | 1u; for (int i = 0; i < 4; ++i) rng.next();
        skill = clampd(skillNow + 0.08 * rng.gauss(), 0, 1); hurry = 0; calm = false; launchTrim = 1 + mix(0.16, 0.03) * steady() * rng.gauss(); quits = rng.uni() < mix(0.5, 0.05);
        line();
    }
    void line() {                                              // back on the start line
        fault = Fault::None; blipT = 0; blip = 0.5; felt = foot = spinT = bogT = missT = limT = 0; gearSeen = 0; revs = 0.3; lost = false;
        const double slow = -mix(0.13, 0.015) * std::log(1 - 0.98 * rng.uni());        // most starts are alike, a few are asleep
        react = std::max(0.02, mix(0.30, 0.045) + mix(0.07, 0.022) * rng.gauss() + slow - 0.05 * hurry);
        if (rng.uni() < 0.03 + 0.10 * std::max(0.0, hurry)) react = -0.03 - 0.12 * rng.uni();      // went on the last amber
    }
    void practise() { skill = 0.7; hurry = 0; launchTrim = 1; quits = false; calm = true; line(); fault = Fault::None; react = 0.3; }   // alone and steady, so runs compare
    void learn(bool won) {                                     // remembers the last run
        const double rate = 0.14 * (1 - 0.7 * known.seat());
        if (fault == Fault::Spin) known.launch *= 1 - rate;
        if (fault == Fault::Bog)  known.launch *= 1 + rate;
        launchTrim += (1 - launchTrim) * 0.4; ++known.runs; known.tidy();
        hurry = clampd(fault == Fault::RedLight ? hurry - 0.6 : won ? 0.5 * hurry : hurry + 0.35, -0.5, 1);
    }
    static double launchRpm(const EngineSpec& s, double trim) {
        const double red = s.limiterRpm > 0 ? s.limiterRpm : s.redline;
        const double at = (s.converter ? 0.24 : 0.20 + 0.16 * s.grip * (s.drive == Drive::All ? 1.7 : 1.0) + (s.blown == Blown::Turbo ? 0.12 : 0)) * trim;
        return s.idle + clampd(at, 0.12, 0.75) * (red - s.idle);
    }
    static double shiftRpm(double red, double skill, double trim) { return red * std::min(0.985, 0.935 + 0.043 * skill + trim); }
    // since: seconds since letting go (below zero: on the line). ahead: metres in front. left: metres to the finish.
    void drive(Engine& him, double since, double ahead, double left, double dt, bool standing = true) {
        const Telemetry b = him.telemetry(); const EngineSpec& s = him.spec;
        const double red = s.limiterRpm > 0 ? s.limiterRpm : s.redline;
        const bool selfShift = s.converter || s.gearbox == Gearbox::Auto || s.gearbox == Gearbox::CVT;
        him.setAutomatic(selfShift); him.setClutch(0);
        if (standing) him.setLine(since < 0);
        if (since < 0 && !standing) { foot = 0.4; him.setBrake(0); him.setThrottle(foot); return; }  // rolling side by side, waiting for the horn
        if (since < 0) { stage(him, b, since, red, dt); return; }
        if (fault == Fault::None && react < 0) fault = Fault::RedLight;
        him.setBrake(left < -60 ? 0.35 : 0);
        if (left <= 0) { foot = std::max(0.0, foot - dt / 0.12); him.setThrottle(foot); return; }    // over the line: lift, then brake

        // The right foot: squeezes on, feels wheelspin a moment late, backs out, and creeps in again.
        felt += (std::fabs(b.slip) - felt) * std::min(1.0, dt / mix(0.26, 0.09));
        const double ease = clampd((felt - mix(0.30, 0.15) - known.feet) * 2.6, 0, mix(0.62, 0.80));
        double to = 1 - ease;
        if (ahead > 45 && left < 80) to = 0.55;                                                       // won it: coasts home
        if (!lost && quits && ahead < -45 && left > 20) { lost = true; if (fault == Fault::None) fault = Fault::Lift; }
        if (lost) to = 0.35;
        foot += clampd(to - foot, -dt / 0.12, dt / (foot < 0.75 ? mix(0.55, 0.22) : 0.30));

        if (standing && since < 2.5 && fault == Fault::None) {
            spinT = std::fabs(b.slip) > 0.50 ? spinT + dt : std::max(0.0, spinT - dt);
            bogT  = !s.converter && since > 0.25 && b.rpm < s.idle + 0.08 * (red - s.idle) && b.gear == 1 ? bogT + dt : 0;
            if (spinT > 0.60) fault = Fault::Spin; else if (bogT > 0.40) fault = Fault::Bog;
        }
        double gas = foot, clutch = 0;
        if (!selfShift) gas = hands(him, b, s, red, ahead, left, dt, gas, clutch);
        him.setClutch(clutch); him.setThrottle(gas);
    }

private:
    Rng rng;
    double skill = 0.5, hurry = 0, launchTrim = 1;             // hurry: how badly this one wants it
    double blipT = 0, blip = 0.5, felt = 0, foot = 0, spinT = 0, bogT = 0, missT = 0, limT = 0, revs = 0.3, point = 0.96;
    int gearSeen = 0; bool quits = false, lost = false, slips = false, calm = false;

    double mix(double rookie, double pro) const { return rookie + (pro - rookie) * skill; }
    double steady() const { return 1 - 0.6 * known.seat(); }   // practice makes mistakes rarer, never impossible

    void stage(Engine& him, const Telemetry& b, double since, double red, double dt) {
        const EngineSpec& s = him.spec;
        him.setBrake(1); him.setTraction(false);
        if (since < -1.9) {                                     // nerves: blips at the line
            blipT -= dt;
            if (blipT <= 0) { blip = blip > 0.1 ? 0 : 0.30 + 0.45 * rng.uni(); blipT = blip > 0 ? 0.12 + 0.14 * rng.uni() : 0.35 + 0.8 * rng.uni(); }
            him.setThrottle(blip); foot = 0; return;
        }
        if (s.launchCtl && skill > 0.35) { him.setThrottle(1); foot = 0.8; return; }     // the car holds the revs
        // By foot: chase the launch revs, never quite steady. Grip and a turbo ask for more.
        const double want = launchRpm(s, known.launch * launchTrim) * (1 + mix(0.07, 0.02) * std::sin(since * 7.3));
        revs = clampd(revs + (want - b.rpm) / red * 2.2 * dt, 0.03, 0.7);
        foot = clampd(revs + (want - b.rpm) / red * 1.6, 0, 0.72);
        him.setThrottle(foot);
    }
    double hands(Engine& him, const Telemetry& b, const EngineSpec& s, double red, double ahead, double left, double dt, double gas, double& clutch) {
        const bool stick = s.gearbox == Gearbox::Manual && s.shiftTime >= 0.1;
        const double heat = 1 + 0.6 * std::max(0.0, hurry) + (std::fabs(ahead) < 6 && left < 200 ? 0.5 : 0);     // a close race makes hands clumsy
        if (missT > 0) {                                         // it did not go in: clutch down, revs flare, try again
            missT -= dt; clutch = 1;
            if (missT <= 0) { him.shift(+1); clutch = 0; }
            return missT > 0.25 ? 0.45 : 0.1;
        }
        if (b.shifting || b.gear <= 0 || b.gear >= s.gears) { limT = 0; return gas; }
        if (gearSeen != b.gear) {                                 // decide where to change this one
            gearSeen = b.gear; limT = 0;
            point = std::min(0.985, 0.935 + 0.043 * skill + known.shift + (calm ? 0 : mix(0.035, 0.008) * steady() * heat * rng.gauss()));
            slips = stick && !calm && rng.uni() < mix(0.075, 0.006) * steady() * heat;
        }
        limT = b.rpm > red * 0.90 && (b.limiter || b.rpm > red * 0.985) ? limT + dt : std::max(0.0, limT - 0.5 * dt);   // ran into the limiter: a beat later the hand moves
        if (b.rpm > red * point || limT > mix(0.22, 0.05) || (b.gear == 1 && felt > 0.35 && b.rpm > red * 0.80)) {
            if (slips) { slips = false; missT = 0.35 + 0.35 * rng.uni(); if (fault == Fault::None) fault = Fault::MissedShift; clutch = 1; return 0.2; }
            him.shift(+1);
        }
        return gas;
    }
};

// The rival alone at the strip. Each run changes one thing; only what is quicker is kept.
class Practice {
public:
    Habits best;                                               // what he does now
    int trying = -1; double tried = 0, gain = 0;               // -1 a run as he knows it, 0 launch, 1 shift, 2 feet

    void start(const Habits& h, const EngineSpec& s, uint32_t seed) {
        best = h; best.tidy(); rng.s = seed | 1u; for (int i = 0; i < 4; ++i) rng.next();
        first = s.launchCtl || s.gearbox == Gearbox::CVT ? 2 : 0; turn = first; dir = rng.uni() < 0.5 ? -1 : 1;
        size = 1.0 / (1 + best.runs / 30.0); ref = 0; gain = 0; next();
    }
    double rpm(const EngineSpec& s) const {                    // the revs he is trying
        const double red = s.limiterRpm > 0 ? s.limiterRpm : s.redline;
        return trying == 0 ? RivalDriver::launchRpm(s, tried) : trying == 1 ? RivalDriver::shiftRpm(red, 0.7, tried) : 0;
    }
    // Drives a fresh car for this long. True when the run is over: then hand over a new one.
    bool step(Engine& car, double seconds) {
        double a, b, c, d; const double dt = 0.005; const int n = static_cast<int>(SR * dt);
        for (; seconds > 0; seconds -= dt) {
            const double kmh = car.telemetry().kmh;
            driver.drive(car, since, 0, QUARTER - metres, dt);
            for (int i = 0; i < n; ++i) car.step(a, b, c, d);
            since += dt; if (since > 0) metres += 0.5 * (kmh + car.telemetry().kmh) / 3.6 * dt;
            if (metres >= QUARTER || since > 40) { score(since > 40 ? 99 : since - (metres - QUARTER) / std::max(1.0, car.telemetry().kmh / 3.6)); return true; }
        }
        return false;
    }

private:
    static constexpr double QUARTER = 402.336;
    Rng rng; RivalDriver driver; Habits now;
    double since = 0, metres = 0, ref = 0, size = 1, dir = 1; int first = 0, turn = 0;

    void next() {
        now = best; trying = ref > 0 ? turn : -1;
        const double by = dir * size * (0.6 + 0.8 * rng.uni());
        if (trying == 0) now.launch *= 1 + 0.25 * by;
        if (trying == 1) now.shift += 0.04 * by;
        if (trying == 2) now.feet += 0.10 * by;
        now.tidy(); tried = trying == 0 ? now.launch : trying == 1 ? now.shift : now.feet;
        driver.known = now; driver.practise(); since = -1.8; metres = 0;
    }
    void score(double et) {
        const int runs = best.runs + 1; gain = 0;
        if (ref <= 0) ref = et;
        else if (et < ref - 0.002) { gain = ref - et; ref = et; best = now; size = std::min(1.5, size * 1.3); }     // quicker: more of the same
        else if (dir > 0) dir = -1;                                                                           // the other way
        else { dir = 1; if (++turn > 2) { turn = first; size = std::max(0.12, size * 0.6); } }
        best.runs = runs; best.best = ref; next();
    }
};

class DragRace {
public:
    enum class Phase { Off, Staging, Running, Done };
    using Fault = ::Fault;
    enum class Rate  { None, Early, Perfect, Late };
    enum class Cue   { None, Amber, Green, Foul, Pass, Win, Lose };
    struct Car { double metres = 0, react = -1, ft60 = 0, eighth = 0, line = 0, trap = 0; double et() const { return line > 0 ? line - react : 0; } };
    struct View {
        Phase phase = Phase::Off; int lights = 0;                               // 1-3 amber, 4 green
        double clock = 0, metres = 402.336, rateAge = 9; Car me, rival;
        bool foul = false, draft = false, won = false, holeshot = false;
        int shifts = 0, perfect = 0; Rate rate = Rate::None; Fault fault = Fault::None;
    } v;

    void start(double metres, int skill, uint32_t seed, bool again = false) {      // again: the same rival
        v = View{}; v.phase = Phase::Staging; v.metres = metres; rng.s = seed | 1u; for (int i = 0; i < 4; ++i) rng.next();
        t = 0; firstAmber = 1.2 + 1.3 * rng.uni(); dragMe = dragHim = 1; wasShifting = drafting = limited = false; cue = Cue::None;
        const double level[] = {0.12, 0.55, 0.93};
        if (again) driver.line(); else driver.meet(level[std::max(0, std::min(2, skill))], seed);
        react = driver.react;
    }
    void know(const Habits& h) { driver.known = h; driver.known.tidy(); }           // before start()
    const Habits& known() const { return driver.known; }
    void stop() { v = View{}; }
    // The player lets go of the line. Too soon is a red light.
    void launch() {
        if (v.phase == Phase::Staging) { v.foul = true; v.lights = 0; finish(Cue::Foul); }
        else if (v.phase == Phase::Running && v.me.react < 0) v.me.react = v.clock;
    }
    bool held() const { return v.phase == Phase::Staging || (v.phase == Phase::Running && v.me.react < 0); }
    Cue takeCue() { const Cue c = cue; cue = Cue::None; return c; }

    // Call once per audio block, after the player's pedals are set. Drives the rival and keeps the clock.
    void tick(Engine& me, Engine& him, double dt, bool manual) {
        if (v.phase == Phase::Off) return;
        const Telemetry a = me.telemetry(), b = him.telemetry();
        t += dt; v.rateAge += dt;
        const double green = firstAmber + 1.5;
        v.clock = t - green;
        if (held()) me.setBrake(1);
        me.setLine(held());
        if (v.phase == Phase::Staging) {
            const int want = t < firstAmber ? 0 : std::min(4, 1 + static_cast<int>((t - firstAmber) / 0.5));
            if (want > v.lights) { v.lights = want; cue = want == 4 ? Cue::Green : Cue::Amber; if (want == 4) v.phase = Phase::Running; }
        }
        if (v.phase == Phase::Done) { driver.drive(him, v.clock - react, 0, v.foul ? 1e3 : -v.rival.metres, dt); me.setDragScale(1); him.setDragScale(1); v.rival.metres += b.kmh / 3.6 * dt; v.me.metres += a.kmh / 3.6 * dt; return; }

        if (v.clock >= react && v.rival.react <= -1) v.rival.react = react;
        driver.drive(him, v.clock - react, v.rival.metres - v.me.metres, v.metres - v.rival.metres, dt);
        v.fault = driver.fault;
        if (v.phase == Phase::Running && v.me.react >= 0) advance(v.me, a.kmh / 3.6, dt);
        if (v.rival.react > -1) advance(v.rival, b.kmh / 3.6, dt);

        // Tuck in behind the other car and the air stops pushing back.
        const double gap = v.rival.metres - v.me.metres;
        v.draft = gap > 1.5 && gap < 20 && a.kmh > 70;
        dragMe += ((v.draft ? 0.80 : 1.0) - dragMe) * std::min(1.0, dt * 6);
        dragHim += ((gap < -1.5 && gap > -20 && b.kmh > 70 ? 0.80 : 1.0) - dragHim) * std::min(1.0, dt * 6);
        me.setDragScale(dragMe); him.setDragScale(dragHim);
        if (drafting && !v.draft && gap < 2 && a.kmh > 70) cue = Cue::Pass;
        drafting = v.draft;

        rateShift(a, me.spec, manual);
        const bool meIn = v.me.line > 0, himIn = v.rival.line > 0;
        if ((meIn && himIn) || (meIn && v.clock > v.me.line + 6) || v.clock > 90) {
            v.won = meIn && (v.fault == Fault::RedLight || !himIn || v.me.line < v.rival.line);
            v.holeshot = meIn && himIn && v.fault != Fault::RedLight && (v.me.line < v.rival.line) != (v.me.et() < v.rival.et());
            driver.learn(!v.won); finish(v.won ? Cue::Win : Cue::Lose);
        }
    }

private:
    Rng rng;
    double t = 0, firstAmber = 1.2, react = 0.3, dragMe = 1, dragHim = 1, shiftFrom = 0;
    bool wasShifting = false, drafting = false, limited = false;
    RivalDriver driver; Cue cue = Cue::None;

    void finish(Cue c) { v.phase = Phase::Done; v.draft = false; cue = c; }
    void advance(Car& c, double speed, double dt) {
        const double before = c.metres; c.metres += speed * dt;
        auto crossed = [&](double at) { return before < at && c.metres >= at ? v.clock - (c.metres - at) / std::max(speed, 0.1) : 0; };
        if (const double x = crossed(18.288)) c.ft60 = x - c.react;
        if (const double x = crossed(201.168)) c.eighth = x - c.react;
        if (const double x = crossed(v.metres)) if (c.line <= 0) { c.line = x; c.trap = speed * 3.6; }
    }
    void rateShift(const Telemetry& a, const EngineSpec& s, bool manual) {
        const double red = s.limiterRpm > 0 ? s.limiterRpm : s.redline;
        if (!a.shifting) { shiftFrom = a.rpm / red; limited = a.limiter && !a.launch; }
        if (manual && v.phase == Phase::Running && a.shifting && !wasShifting && v.me.react >= 0 && v.me.line <= 0) {
            v.rate = limited ? Rate::Late : shiftFrom >= 0.92 ? Rate::Perfect : Rate::Early;
            ++v.shifts; v.perfect += v.rate == Rate::Perfect; v.rateAge = 0;
        }
        wasShifting = a.shifting;
    }
};
