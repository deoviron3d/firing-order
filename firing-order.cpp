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
//  ADD YOUR OWN ENGINE: see makeEngines(), section 5. Loudness is set automatically.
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
static void flushDenormals() {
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
enum class Valve { None, BlowOff, Flutter };

struct CylSpec  { double fireDeg; int bank; double headerLen; int header; }; // header -1 = its own
struct PipeSpec { double len, dia, lossHz, gain; };                          // metres, metres, Hz, 0..1

struct EngineSpec {
    std::string name, blurb;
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
    bool   launchCtl = false; double launchAt = 0.42;   // fraction of idle..redline held on launch
    double antilag = 0;                          // 0..1, off-throttle boost held by late burning
    bool   jake = false;                         // compression-release (Jake) engine brake
    std::vector<double> ratios;                  // optional real gear ratios, 1st..top
    double cdA = 0;                              // optional drag area, m^2 (0 = derived from vmax)
};

// =============================================================================
//  4. THE ENGINE SIMULATION
// =============================================================================

struct Telemetry {
    double rpm = 0, throttle = 0, pedal = 0, brake = 0, clutch = 1, map = 1, boost = 0, kmh = 0, kw = 0, nm = 0, slip = 0, g = 0;
    int  gear = 0;
    bool running = false, limiter = false, shifting = false, clutchSlip = false, traction = false, launch = false;
    bool automatic = false, tcOn = true;
    bool deact = false, jake = false, vtec = false;
    double camDeg = 0;
};

class Engine {
public:
    EngineSpec spec;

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
    void toggleIgnition()      { if (ignition) ignition = false; else start(); }
    void start()               { ignition = true; starter = 5.0; catchT = 0.45 + 0.5 * rng.uni(); }
    void warmStart()           { ignition = true; catchT = 0; omega = spec.idle * 2 * PI / 60; }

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
    double gearRpm(int g) const { return wheel * ratio(g) * 60 / (2 * PI); }              // rpm the wheels would ask for

    Telemetry telemetry() const {
        Telemetry t;
        t.rpm = rpm(); t.throttle = thr; t.pedal = pedal; t.brake = brake; t.clutch = 1 - clutchPedal;
        t.map = pPlenum / PATM; t.boost = boost / 1e5;
        t.kmh = vel * 3.6; t.nm = showT; t.kw = std::max(0.0, showT * omega / 1000);
        t.gear = shifting && swapped ? shiftTo : gear;
        t.running = ignition && rpm() > spec.idle * 0.5; t.limiter = limiting;
        t.shifting = shifting; t.clutchSlip = gear > 0 && !shifting && !locked && pedal > 0.03 && ignition;
        t.slip = slip; t.g = accel / 9.81; t.traction = tcCut > 0.08; t.launch = launchHold; t.automatic = automatic; t.tcOn = tcOn;
        t.deact = deactOn; t.jake = jakeOn; t.vtec = vtecState > 0.5; t.camDeg = vvtNow;
        return t;
    }
    double rpm() const { return omega * 60 / (2 * PI); }

    double road = 0;             // tyres and wind, a fifth microphone signal written by step()

    // One simulation step. Fills the exhaust (stereo), intake and mechanical signals.
    void step(double& exL, double& exR, double& in, double& mech) {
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
        stepCrank(torque);
        stepMechanical(knock, mech);
        road = roadSound();

        exL *= gEx * spec.exLevel; exR *= gEx * spec.exLevel;
        in = in * gIn * spec.inLevel + blowerSound();
        if (spec.propeller) { double p = propSound(); exL += p; exR += p; }
    }

private:
    struct Cylinder {
        CylSpec s{};
        int header = 0;
        double V = 0, P = PATM, T = 400, m = 0, mf = 0;   // volume, pressure, temp, mass, fresh mass
        double back = 0;                                   // burnt gas pushed back into the intake
        double Q = 0, xb = 0, burnStart = 0, burnDur = 50; // heat release
        bool   armed = true, burning = false;
        double Ux = 0;                                     // last exhaust flow
        double trim = 1;                                   // each cylinder is a little different
        int    idx = 0; bool dead = false;                   // firing index; dead = deactivated
        double Pcc = PATM;                                 // crankcase pressure (two-stroke)
        double lastPh = 0;
        Pipe   runner;
    };
    struct Header { Pipe pipe; int bank = 0; double U = 0, Ulast = 0; };
    struct Bank {
        std::vector<Pipe> pipes;
        std::vector<int>  heads;
        OnePole tip, n1, n2, air;
        double fuel = 0, popEnv = 0, popTail = 0, popAmp = 0, popRise = 0, popTau = 0.002, panL = 0.7, panR = 0.7;
        double pj = 0, fIn = 0;
    };

    std::vector<Cylinder> cyls;
    std::vector<Header>   headers;
    std::vector<Bank>     banks;
    Pipe duct;
    OnePole ductTip, inNoise;
    Rng rng;

    double cycle = 720, norm = 1;             // shaft degrees per cycle; scale to 4-stroke degrees
    double Vd = 0, Vc = 0, crankR = 0, rodL = 0, pistonA = 0;
    double Aex = 0, Ain = 0, Athr = 0, Vpl = 0;

    double omega = 0, thetaDeg = 0;
    double pedal = 0, thr = 0, thrLP = 0, idleTrim = 0.02, idleAir = 0, idleSpark = 1, rateLP = 0, lastRpm = 0, brake = 0, rpmFast = 0;
    double gasTarget = 0, brakeTarget = 0, clutchTarget = 0, clutchPedal = 0, want = 0, alpha = 0, lastOmega = 0;
    double pPlenum = PATM, boost = 0, turbo = 0, exFlow = 0, exFlowRef = 1, throttleFlow = 0;
    double heat = 0.4, torqueLP = 0, peakTorque = 100;
    bool   ignition = false;
    double catchT = 0, starter = 0, fuelCut = 0, limitHold = 0;
    bool   limiting = false, overrun = false, cutSpark = false;
    bool   fuelLimiting = false, deactOn = false, jakeOn = false, lagOn = false, vtecOn = false;
    double cold = 1, coldNow = 1, softCut = 0, vvtNow = 0, vtecState = 0, deactT = 0, rootsBoost = 0, convMult = 1;
    bool   holdRpm = false;
    // gearbox and clutch
    int    gear = 0, shiftFrom = 0, shiftTo = 0, queued = 0;
    bool   shifting = false, swapped = false, quick = false, locked = false, automatic = false, launchHold = false;
    double shiftT = 0, bite = 1, twist = 0, shaftT = 0, autoWait = 0, userHold = 0, matchedT = 0;
    // car
    double vel = 0, accel = 0, wheel = 0, slip = 0, tyreF = 0, gTop = 1, tcCut = 0, tcHeld = 0, showT = 0;
    bool   tcOn = true;
    double bovPhase = 0, bovT = 0, bovAmp = 0, lastThr = 0;
    double phTurbo = 0, phBlower = 0, phGear = 0, phStart = 0, phProp = 0;
    OnePole bovLp, bovHp, propLp, propHp, whLp, roadLp, windLp, windHp, scrubLp;
    Biquad sq1, sq2;
    double sqEnv = 0, clunk = 0;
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
            bk.n1.set(3200); bk.n2.set(260); bk.air.set(spec.airHz);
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
        roadLp.set(260); windLp.set(900); windHp.set(250); scrubLp.set(2600);
        sway.set(2.5); soft.set(2600); wet.set(3500); cheeks.bandpass(250, 1.1, SR);
        sq1.bandpass(815, 14, SR); sq2.bandpass(1240, 11, SR);

        const double perCycle = spec.kind == Kind::TwoStroke ? 2 : 1;
        const double shown = spec.litres * (spec.kind == Kind::Rotary ? 2 : 1);
        peakTorque = 95 * shown * perCycle * (1 + 0.8 * spec.boostBar);
        exFlowRef = shown * 1e-3 * perCycle * 1.1 * spec.redline / 120 * 0.42;
        gTop = spec.redline * 2 * PI / 60 / (spec.vmax / 3.6);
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
    }
    bool muteExtras = false;

    // ---- geometry ------------------------------------------------------------
    double volume(double deg) const {
        const double a = deg * PI / 180;
        if (spec.kind == Kind::Rotary) return Vc + Vd * 0.5 * (1 - std::cos(a));
        const double s = crankR * std::sin(a);
        return Vc + pistonA * (crankR + rodL - crankR * std::cos(a) - std::sqrt(rodL * rodL - s * s));
    }
    // Opening of a valve (smooth cam) or port (quick, square-ish) at an angle, 0..1.
    double opening(double ph, double open, double close) const {
        double u = (ph - open) / (close - open);
        if (u <= 0 || u >= 1) return 0;
        double s = std::sin(PI * u);
        return spec.kind == Kind::FourStroke ? s * s * (1.35 - 0.35 * s * s) : std::sqrt(s);
    }

    // ---- the driver's feet ----------------------------------------------------------
    static double travel(double now, double to, double secondsUp, double secondsDown) {
        return now + clampd(to - now, -DT / secondsDown, DT / secondsUp);
    }
    void pedals() {
        pedal       = travel(pedal, gasTarget, spec.pedalTime, spec.pedalTime * 0.55);
        brake       = travel(brake, brakeTarget, 0.25, 0.12);
        clutchPedal = travel(clutchPedal, clutchTarget, 0.09, 0.11);
    }

    // ---- gearbox: what the driver's hand, foot and the gearbox do during a shift ----------
    void beginShift(int to) {
        shiftFrom = gear; shiftTo = to; shifting = true; swapped = false; shiftT = matchedT = 0;
        quick = spec.shiftTime < 0.1 && gear > 0 && to > gear;
        if (gear == 0) { bite = 0; locked = false; }
    }
    void swapGear() {
        gear = shiftTo; swapped = true; twist = 0;
        clunk = 6.0 + 9.0 * clampd(std::fabs(shaftT) / peakTorque, 0, 1);              // dogs / synchros engaging
    }
    void finishShift() {
        shifting = false; autoWait = std::max(0.30, userHold); userHold = 0;
        if (queued) { const int q = queued; queued = 0; shift(q); }
    }
    void gearbox() {
        alpha += ((omega - lastOmega) / DT - alpha) * DT * 70; lastOmega = omega;          // crank acceleration
        want = pedal; cutSpark = false;
        double biteTo = 1, open = 0.045, close = 0.12;
        launchHold = (spec.crackle >= 0.3 || spec.launchCtl) && !spec.diesel && ignition && gear == 1 && !shifting
                     && brake > 0.35 && pedal > 0.75 && vel < 0.7;

        if (shifting) {
            shiftT += DT;
            const double S = spec.shiftTime, idleW = spec.idle * 2 * PI / 60, redW = spec.redline * 2 * PI / 60;
            const double wt = std::max(wheel * ratio(shiftTo), idleW);                     // crank speed the new gear needs
            if (shiftTo == 0) {                                                            // out of gear
                biteTo = 0; open = 0.025;
                if (bite < 0.05 || gear == 0) { swapGear(); bite = 1; locked = false; finishShift(); }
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
                if (!swapped && bite < 0.05 && shiftT > S * 0.5) { swapGear(); locked = wt > idleW * 1.1; bite = 0; }
                const double ahead = omega + alpha * 0.050;                                 // where the revs are heading
                if (std::fabs(omega - wt) < 0.030 * redW) matchedT += DT;
                const bool ready = swapped && (matchedT > 0.012 || shiftT > S + 0.50);
                biteTo = ready ? 1 : 0; close = 0.10;
                const double blip = clampd(9.0 * (wt * 1.01 - ahead) / redW + 0.05, 0, 0.95);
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
        const double up = std::max(spec.idle * 1.8, red * (0.29 + 0.685 * pedal));
        const double down = red * std::max(0.17 + 0.55 * pedal, brake > 0.1 ? 0.32 + 0.34 * brake : 0.0);
        if (gear < spec.gears && locked && pedal > 0.02 && r > up && std::fabs(slip) < 0.25) shift(+1);
        else if (gear > 1 && gearRpm(gear - 1) < down) shift(-1);
    }

    // ---- idle control, limiter, turbo --------------------------------------------------
    void controls() {
        const double r = rpm(), red = spec.redline;
        thrLP += (want > thrLP ? kOpen : kClose) * (want - thrLP);

        // Warm-up: a cold engine idles fast, drags more and burns rougher until it warms.
        if (!ignition) cold += (1 - cold) * DT * 0.004;
        else cold = clampd(cold * (1 - DT * (0.16 + 0.55 * clampd(thrLP + 0.3 * r / red, 0, 1))), 0, 1);
        coldNow = cold;
        const double idleTarget = spec.idle * (1 + 0.20 * coldNow);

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
        if (ignition && !holdRpm && rpmFast < idleTarget * 2.2 && thrLP < 0.03 && catchT <= 0 && !(gear > 0 && locked))
            idleTrim = clampd(idleTrim + clampd(err, -0.3, 0.3) * DT * (spec.diesel ? 0.35 : 0.045 * gScale), 0.0005, spec.diesel ? 0.45 : 0.08);
        if (spec.diesel) { thr = clampd(std::max(thrLP, clampd(idleTrim + 0.30 * err, 0, 0.5)), 0, 1); idleAir = 0; }
        else             { thr = clampd(thrLP, 0, 1); idleAir = clampd(idleTrim + 0.020 * gScale * err - 0.002 * gScale * rateLP, 0, 0.12); }
        idleSpark = r < idleTarget * 1.5 && thr < 0.05 ? clampd(1 + 1.5 * err, 0.70, 1.15) : 1;
        if (!ignition) thr = idleAir = 0;
        // Anti-lag: hold the throttle cracked open off-throttle so air keeps reaching the exhaust.
        lagOn = spec.antilag > 0 && spec.blown == Blown::Turbo && ignition && !spec.diesel
             && want < 0.05 && thrLP < 0.10 && r > spec.idle * 2.0 && coldNow < 0.6;
        if (lagOn) thr = std::max(thr, 0.14 + 0.10 * spec.antilag);

        // Rev limiter: cuts the spark until the revs have dropped a little. Holding the brake
        // and the gas in first gear uses it as launch control, at a lower speed.
        const double lim = launchHold ? spec.idle + spec.launchAt * (red - spec.idle) : red;
        softCut = 0;
        if (spec.limitStyle == Limit::Soft) {                       // retard and weaken, revs settle on the soft wall
            if (!holdRpm) softCut = clampd((r - lim) / (0.045 * red), 0, 1);
            limiting = softCut > 0.55;
        } else if (spec.limitStyle == Limit::Fuel) {                // fuel cut: the charge still leaves, and pops
            if (fuelLimiting) { limitHold -= DT; if (limitHold <= 0 && r < lim * 0.978) { fuelLimiting = false; limiting = false; } }
            else if (r > lim && !holdRpm) { fuelLimiting = true; limiting = true; limitHold = 0.012; }
        } else {                                                    // spark cut (the original behaviour)
            if (limiting) { limitHold -= DT; if (limitHold <= 0 && r < lim * 0.978) limiting = false; }
            else if (r > lim && !holdRpm) { limiting = true; limitHold = 0.012; }
        }

        // Overrun: most injected engines stop fuelling when you lift off, and ease it back in near idle.
        overrun = want < 0.02 && thrLP < 0.08 && !spec.diesel && r > spec.idle * (overrun ? 1.5 : 2.0);
        if (lagOn) overrun = false;                                 // anti-lag keeps fuelling off-throttle
        fuelCut = clampd(fuelCut + DT * (overrun ? 7.0 : (want > 0.02 ? -40.0 : -4.0)), 0, 1);
        if (lagOn) fuelCut = 0;
        if (catchT > 0) catchT -= DT;                                   // still cranking, not caught yet
        spark = ignition && !cutSpark && !(spec.limitStyle == Limit::Spark && limiting) && catchT <= 0;

        if (starter > 0) { starter -= DT; if (r > spec.idle * 0.7) starter = 0; }
        else if (ignition && !holdRpm && rpmFast < spec.idle * 0.35) starter = 2.0;          // about to stall: crank it again

        // Forced induction
        if (spec.blown == Blown::Turbo) {
            double drive = clampd(exFlow / exFlowRef, 0, 1.6);
            double target = std::min(1.0, std::pow(drive, 0.8) * (0.25 + 0.75 * thr));
            if (lagOn) target = std::max(target, 0.35 + 0.45 * spec.antilag);   // held spooled by late burning
            double tau = (target > turbo ? 0.55 : 0.85) * spec.spool;
            turbo += (target - turbo) * DT / tau;
            boost = spec.boostBar * 1e5 * turbo * turbo;
            if (lastThr - thrLP > 0.35 && boost > 0.22e5 && bovT <= 0 && spec.bov != Valve::None) {
                bovT = spec.bov == Valve::BlowOff ? 0.55 : 0.95;
                bovAmp = clampd(boost / (spec.boostBar * 1e5), 0, 1); bovPhase = 0;
                if (spec.bov == Valve::BlowOff) turbo *= 0.8;
            }
            lastThr += (thrLP - lastThr) * DT * 9;
        } else if (spec.blown == Blown::Roots) {
            // Roots blower with a bypass valve: it takes a moment to close (full boost) or open (none).
            const double wantBoost = smooth01(thr * 1.3) * clampd(r / red * 1.8, 0, 1);
            rootsBoost += (wantBoost - rootsBoost) * DT * (wantBoost > rootsBoost ? 7.0 : 10.0);
            boost = spec.boostBar * 1e5 * rootsBoost;
        } else if (spec.blown == Blown::Centrifugal) {
            // Gear-driven impeller (9.2x crank on the Kawasaki H2): boost rises with the square of speed.
            const double x = clampd(r / red, 0, 1.05);
            boost = std::min(spec.boostBar * 1e5, spec.boostBar * 1e5 * x * x * (0.15 + 0.85 * smooth01(thr * 1.35)));
        }
        double load = clampd(exFlow / exFlowRef, 0, 1);
        heat += (load - heat) * DT * 1.2;
    }
    bool spark = false;
    double kOpen = 0, kClose = 0;                                       // throttle plate speed

    // ---- combustion ------------------------------------------------------------
    // Called once per cycle: decides how much heat this charge will release and when.
    void armCombustion(Cylinder& c) {
        if (c.dead) { c.burning = false; return; }            // lifters collapsed: no fuel, no spark, no breath
        const double n = clampd(rpm() / spec.redline, 0, 1);
        const double fresh = clampd(c.mf / std::max(c.m, 1e-9), 0, 1), residual = 1 - fresh;
        const double fuelMix = 2.55e6;                                   // J per kg of mixture
        double eff = 1, late = 0;
        c.burning = false;

        if (spec.diesel) {
            if (!ignition || catchT > 0 || fuelLimiting || jakeOn) return;
            if (spec.limitStyle != Limit::Soft && limiting) return;
            double full = c.mf * 1.75e6;
            c.Q = full * std::min(1.0, thr) * (1 + spec.burnVar * (1 + 0.8 * coldNow) * rng.gauss()) * c.trim;
            if (softCut > 0) c.Q *= 1 - 0.92 * softCut;
            if (rpm() > spec.redline * 0.97) c.Q *= clampd((spec.redline * 1.03 - rpm()) / (spec.redline * 0.06), 0, 1);
            c.burnStart = -9 - 7 * n; c.burnDur = 62;
            c.burning = c.Q > 0; c.xb = 0;
            c.mf *= 1 - 0.9 * clampd(c.Q / std::max(full, 1e-9), 0, 1);      // oxygen used up
            return;
        }
        // Exhaust gas left in the cylinder slows and sometimes kills the burn -> lumpy idle.
        double dil = clampd((residual - 0.16) / 0.40, 0, 1);
        // Combustion is steadier at full load than at idle.
        const double steady = 1 - 0.65 * clampd(pPlenum / PATM, 0, 1);
        eff = 1 - 0.45 * dil + (spec.burnVar * steady * 1.4 + 0.16 * dil) * (1 + 0.7 * coldNow) * rng.gauss();
        eff *= 1 - 0.08 * coldNow;                            // a cold charge burns weakly and unevenly
        if (softCut > 0) eff *= 1 - 0.92 * softCut;           // soft limiter: weaker and later, never a bang
        bool fire = spark && !fuelLimiting && !(rng.uni() < (dil - 0.62) * 0.9) && !(rng.uni() < tcCut * 0.5);
        if (lagOn && fire) { late = 38 + 20 * spec.antilag * rng.uni(); eff *= 0.55; }   // burn in the exhaust, spool the turbo

        if (fire && fuelCut > 0) {
            // On the overrun a crackle tune fires a few cylinders very late, straight into the exhaust.
            if (rng.uni() < spec.crackle * 0.45 * fuelCut) { late = 48 + 25 * rng.uni(); eff *= 0.95; }
            else if (rng.uni() < fuelCut) { banks[c.s.bank].fuel += c.mf * spec.crackle * 0.6; return; }
        }
        if (!fire) {
            if (catchT <= 0) banks[c.s.bank].fuel += c.mf * (0.25 + spec.crackle);        // unburnt mixture leaves
            return;
        }
        c.Q = c.mf * fuelMix * clampd(eff, 0.1, 1.25) * c.trim * idleSpark;
        double adv = 9 + 17 * n + 6 * (1 - clampd(pPlenum / PATM, 0, 1)) - 6 * dil;
        if (spec.boostBar > 0) adv -= 5 * boost / (spec.boostBar * 1e5);
        if (softCut > 0) adv -= 42 * softCut;                 // retarded towards (and past) TDC
        if (lagOn) adv -= 18 * spec.antilag;
        c.burnStart = -adv + late;
        c.burnDur = spec.burnDur * (1 + 0.55 * dil) * (1 + 0.08 * steady * rng.gauss());
        c.burning = true; c.xb = 0;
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
        if (c.lastPh < -75 && ph >= -75) armCombustion(c);
        valveTicks(c, a);
        c.lastPh = ph;

        // Phaser advance narrows with revs; a two-stage cam opens earlier, closes later and lifts more.
        const double ivO = spec.ivo - vvtNow - 10 * vtecState, ivC = spec.ivc - vvtNow + 34 * vtecState;
        const double exO = spec.evo - 0.6 * vvtNow - 12 * vtecState, exC = spec.evc - 0.6 * vvtNow + 30 * vtecState;
        const double lift = (1 + 0.32 * vtecState) * (c.dead ? 0 : 1);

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

        const double hiss = inNoise.lp(rng.bi()) * std::fabs(Ud) * duct.Z * 0.05;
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
                    double nz = b.n1.lp(rng.bi()); nz -= b.n2.lp(nz);
                    rad += nz * flow * 0.022 * spec.exNoise;
                    p.send(b.fIn, back);
                    rad = b.air.lp(rad);
                    exL += rad * b.panL; exR += rad * b.panR;
                }
            }
        }
    }

    // Unburnt mixture lighting up in the hot exhaust: the pops and bangs.
    double afterfire(Bank& b) {
        b.fuel -= b.fuel * DT * 1.6;
        if (b.popEnv < 0.02) {
            const double unit = Vd * 1.2;
            const double f = b.fuel / unit;
            if (f > 0.15 && heat > 0.12 && rng.uni() < DT * std::min(f, 6.0) * 7.0 * (0.15 + spec.crackle)) {
                b.popAmp = std::min(f, 4.0) * (0.25 + rng.uni()) * unit * 55000;
                b.popEnv = b.popTail = 1; b.popRise = 0; b.popTau = 0.0010 + 0.0022 * rng.uni();
                b.fuel *= 0.35;
            }
        }
        if (b.popTail <= 1e-4) return 0;
        b.popEnv  -= b.popEnv * DT / b.popTau;
        b.popTail -= b.popTail * DT / (b.popTau * 4);
        b.popRise += (1 - b.popRise) * DT / 0.00012;
        // The burning pocket swells, then shrinks again as it cools: a crack, not a thud.
        // Limited so it never exceeds a strong blowdown pulse.
        const double swell = (b.popEnv - 0.25 * b.popTail) * b.popRise;
        return clampd(b.popAmp * 1.25 * swell, -0.25, 0.60) * (1 + 0.5 * rng.bi());
    }

    // ---- a loose flap ---------------------------------------------------------------------
    // Gas pressure pushes the flap open, the pressure drops, the flap slaps shut, and again.
    // Nothing times it: the pitch comes from its tension, which is never steady.
    double flapSound() {
        const double n = clampd(rpm() / spec.redline, 0, 1);
        tank += DT * (thr > 0.05 ? (0.25 - tank) / 3.0 : (1 - tank) / 1.2);               // a long one runs out of pressure
        if (leak > 0) leak -= DT; else if (thr < 0.05 && rng.uni() < DT * 0.35) leak = 0.05 + 0.15 * rng.uni();
        const double to = std::sqrt(thr) * (1.3 + 1.7 * tank) * (spark ? 1 : 0.3) + (leak > 0 ? 1.25 : 0);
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
        if (static_cast<int>(spec.ratios.size()) == spec.gears && g <= spec.gears)
            return gTop * spec.ratios[g - 1] / spec.ratios.back();   // real ratios, same top-gear speed
        if (spec.gears == 1) return gTop;
        double u = static_cast<double>(spec.gears - g) / (spec.gears - 1);
        return gTop * std::pow(spec.spread, std::pow(u, 1.12));
    }
    void stepCrank(double gasTorque) {
        const double n = omega * 60 / (2 * PI) / spec.redline;
        const double vol = spec.litres * 1e-3 * (spec.kind == Kind::Rotary ? 2 : 1);
        const double fmep = (0.55 + 0.45 * n + 0.75 * n * n) * 1e5 * spec.friction;
        const double strokes = spec.kind == Kind::TwoStroke ? 2 * PI : 4 * PI;
        double T = gasTorque;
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
            stepCar(load * ratio(gear) * driveScale);
        }
        if (!holdRpm) omega = std::max(0.0, omega + (T - load) / spec.inertia * DT);
    }

    // The clutch is a friction plate in series with a springy driveline. It locks once both
    // sides turn together, and slips when asked for more torque than it is clamped for.
    double clutchTorque() {
        if (gear == 0) { twist = shaftT = 0; locked = false; return 0; }
        const double idleW = spec.idle * 2 * PI / 60, redW = spec.redline * 2 * PI / 60;
        const double wg = wheel * ratio(gear), d = omega - wg;
        double engage = bite * (1 - smooth01(clutchPedal * 1.15));
        convMult = 1;
        if (spec.converter && !locked) {
            // Fluid coupling: pump absorbs K*w^2, the stator multiplies turbine torque until the
            // coupling point (~0.85 speed ratio, torque ratio 2.0 at stall falling to 1.0).
            // A lock-up clutch then ties pump and turbine together, as on a real automatic.
            const double sr = clampd(wg / std::max(omega, 0.001), 0, 1.25);
            if (sr > 0.86 && bite > 0.9 && clutchPedal < 0.1 && vel > 3) locked = true;
            else {
                const double stallW = std::max(idleW * 2.4, redW * 0.27);
                const double K = peakTorque / (stallW * stallW);
                const double Tp = K * omega * omega;
                convMult = sr < 0.85 ? 2.0 - 1.0 * (sr / 0.85) : 1.0;
                double T = sr <= 1.0 ? Tp * engage : -Tp * 0.6 * (sr - 1.0) * engage;
                T = clampd(T, -2.4 * peakTorque, 2.4 * peakTorque);
                twist = 0; shaftT = T * convMult;
                return T;                                       // engine sees pump torque; wheels see T*convMult
            }
        }
        if (locked && !shifting && (wg < idleW * 0.90 || (pedal < 0.03 && wg < idleW * 1.12))) locked = false;
        if (!locked) {                                                    // pulling away: hold the revs up and let it slip
            const double lift = std::pow(pedal, 1.3);
            const double bitePoint = idleW * 1.42 * (1 - lift) + (idleW + 0.34 * (redW - idleW)) * lift;
            engage *= launchHold ? 0 : smooth01((omega - 0.82 * bitePoint) / (0.55 * bitePoint));
            if (std::fabs(d) < 0.012 * redW && wg > idleW * 1.15 && bite > 0.9 && clutchPedal < 0.1) locked = true;
        }
        const double cap = peakTorque * 2.3 * engage * std::sqrt(engage);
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
        const double ls = clampd(accel / 9.81, -1.2, 1.2) * 0.20;
        double dynGrip = spec.grip * (spec.drive == Drive::Rear ? 1 + ls : spec.drive == Drive::Front ? 1 - ls : 1 - 0.25 * std::fabs(ls));
        dynGrip = clampd(dynGrip, 0.15, 2.4);
        tyreF = m * 9.81 * dynGrip * std::sin(1.5 * std::atan(8.5 * slip));
        const double stop = brake * std::min(9.0, spec.grip * 10.5) * m;
        const double top = spec.vmax / 3.6, dragK = spec.cdA > 0 ? 0.5 * 1.225 * spec.cdA : peakTorque * 0.85 * gTop / (top * top);
        const double before = vel;
        wheel += DT / mw * (drive - tyreF - 0.35 * stop * clampd(wheel * 8, 0, 1));
        vel   += DT / m * (tyreF - 0.65 * stop * clampd(vel * 8, 0, 1) - 0.12 * m * clampd(vel * 4, 0, 1) - dragK * vel * vel);
        if (wheel < 0) wheel = 0;
        if (vel < 0) vel = 0;
        accel += ((vel - before) / DT - accel) * DT * 12;                  // smoothed for the g-meter
    }

    // ---- valve train, block, starter, gears -----------------------------------------------
    void valveTicks(Cylinder& c, double a) {
        if (c.dead) return;
        const double prev = c.lastPh < 0 ? c.lastPh + 720 : c.lastPh;
        if (spec.kind != Kind::FourStroke) return;
        const double n = 0.25 + rpm() / spec.redline;
        if (prev < spec.ivc && a >= spec.ivc) tick += n * n * (0.7 + 0.5 * rng.uni());
        if (prev < spec.evc && a >= spec.evc && prev > 90) tick += n * n * (0.5 + 0.5 * rng.uni());
    }
    void stepMechanical(double knock, double& mech) {
        const double k = knockHp.hp(knock) * 2.2e-4;
        clunk -= clunk * DT * 420;
        const double ex = k + tickLp.lp(tick * (0.6 + rng.bi())) * 2.0 + clunk * (0.7 + 0.6 * rng.bi());
        tick -= tick * DT * 2600;
        double y = res[0].run(ex) * 1.2 + res[1].run(ex) + res[2].run(ex) * 0.8;
        mech = mechLp.lp(y) * gMech * spec.mechLevel;
        if (muteExtras) return;

        if (starter > 0 && !spec.flap) {                                    // starter motor pinion whine
            phStart += omega * 11.5 * DT; if (phStart > 2 * PI) phStart -= 2 * PI;
            const double s = std::sin(phStart * 1.0) + 0.6 * std::sin(phStart * 2 + 0.4) + 0.35 * std::sin(phStart * 5) + 0.25 * rng.bi();
            mech += s * 0.05 * clampd(omega / 20, 0, 1);
        }
        if (spec.gearWhine > 0 && gear > 0 && !spec.propeller) {            // straight-cut gears
            phGear += wheel * gTop * (1.6 + 0.12 * gear) * 7.0 * DT;
            if (phGear > 2 * PI) phGear -= 2 * PI * std::floor(phGear / (2 * PI));
            const double l = 0.3 + clampd(std::fabs(shaftT) / peakTorque, 0, 1);
            mech += (std::sin(phGear) + 0.4 * std::sin(2 * phGear)) * spec.gearWhine * l * 0.05 * clampd(vel / 25, 0, 1);
        }
    }
    double roadSound() {
        if (muteExtras || spec.propeller) return 0;
        const double n = rng.bi(), sp = vel / 40;
        double y = roadLp.lp(n) * 3.0 * std::min(1.5, sp) + windHp.hp(windLp.lp(n)) * 0.95 * sp * sp;
        // Tyres past their grip: scrub plus a wavering squeal.
        const double over = clampd((std::fabs(slip) - 0.16) * 4, 0, 1) * clampd(std::fabs(wheel - vel) / 2.0, 0, 1);
        sqEnv += (over - sqEnv) * DT * (over > sqEnv ? 25 : 12);
        if (sqEnv > 0.002) y += sqEnv * ((sq1.run(n) * 17.0 + sq2.run(n) * 9.0) * spec.squeal + scrubLp.lp(n) * 1.3);
        return y;
    }

    // ---- turbo, blow-off valve, supercharger, propeller ----------------------------------------
    double blowerSound() {
        if (muteExtras || spec.blown == Blown::None) return 0;
        wob += 0.0006 * (rng.bi() - wob);
        double y = 0;
        if (spec.blown == Blown::Turbo) {
            const double rps = (250 + 2150 * turbo) / std::sqrt(spec.spool);      // turbo shaft speed
            phTurbo += rps * (1 + 0.05 * wob) * DT; phTurbo -= std::floor(phTurbo);
            const double lvl = std::pow(turbo, 1.6) * (0.35 + 0.65 * thr);
            y += (std::sin(2 * PI * phTurbo) * 0.55 + 0.30 * std::sin(4 * PI * phTurbo)) * lvl * 0.075 * spec.whistle;
            y += whLp.lp(rng.bi()) * lvl * turbo * 0.045 * spec.whistle;            // compressor rush
            if (bovT > 0) {
                bovT -= DT;
                double nz = bovLp.lp(rng.bi()); nz = bovHp.hp(nz);
                if (spec.bov == Valve::BlowOff) {
                    const double t = 0.55 - bovT;
                    y += nz * bovAmp * std::exp(-t * 8.5) * (1 - std::exp(-t * 220)) * 0.95;
                } else {                                                            // compressor surge: "stu-tu-tu"
                    const double t = 0.95 - bovT;
                    bovPhase += (27 - 15 * t) * DT; bovPhase -= std::floor(bovPhase);
                    const double chop = std::exp(-bovPhase * 5.5) * (1 - std::exp(-bovPhase * 60));
                    y += nz * bovAmp * chop * std::exp(-t * 2.6) * 1.5;
                    y += std::sin(2 * PI * phTurbo * 0.5) * chop * bovAmp * std::exp(-t * 3) * 0.10;
                }
            }
        } else if (spec.blown == Blown::Centrifugal) {
            // Impeller at 9.2x crank speed (Kawasaki H2): blade-pass whistle rises with revs.
            phBlower += omega / (2 * PI) * 9.2 * 6 * DT; phBlower -= std::floor(phBlower);
            const double p = 2 * PI * phBlower;
            const double lvl = clampd(boost / std::max(spec.boostBar * 1e5, 1.0), 0, 1) * (0.3 + 0.7 * thr);
            y += (std::sin(p) + 0.45 * std::sin(2 * p + 0.6) + 0.2 * std::sin(3 * p + 1.7)) * lvl * 0.09 * spec.whistle;
            y += whLp.lp(rng.bi()) * lvl * 0.05 * spec.whistle;
        } else {
            // Meshing rotors: pitch locked to the crank, loudness follows boost.
            phBlower += omega / (2 * PI) * 2.15 * 6 * (1 + 0.004 * wob) * DT; phBlower -= std::floor(phBlower);
            const double p = 2 * PI * phBlower;
            const double lvl = (0.10 + 0.9 * boost / (spec.boostBar * 1e5)) * clampd(rpm() / spec.redline * 1.5, 0, 1);
            y += (std::sin(p) + 0.55 * std::sin(2 * p + 0.7) + 0.32 * std::sin(3 * p + 1.9) + 0.15 * std::sin(4 * p)) * lvl * 0.13 * spec.whistle;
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
        s.mass = 1700; s.vmax = 285; s.gears = 6; s.inLevel = 0.30; s.deact = true;   // AFM-style deactivation
        s.grip = 0.80;
    });

    add("Supercharged V8", "6.6 L drag car, open headers, Roots blower", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.75, 0.80, 0.70, 0.85, 0.78, 0.72, 0.88, 0.76});
        s.litres = 6.6; s.boreStroke = 1.15; s.compression = 8.8; s.idle = 950; s.redline = 7200; s.inertia = 0.42;
        s.evo = 108; s.evc = 392; s.ivo = 328; s.ivc = 604; s.burnVar = 0.09;
        s.headerDia = 0.052;
        s.exhaust = {{0.45, 0.089, 12000, 0.99}, {0.35, 0.089, 12000, 0.99}};
        s.steep = 1.25; s.exNoise = 1.3; s.crackle = 0.55;
        s.blown = Blown::Roots; s.boostBar = 0.8; s.inLevel = 0.5; s.whistle = 1.3;
        s.mass = 1450; s.vmax = 300; s.gears = 4; s.spread = 2.9; s.shiftTime = 0.16;
        s.grip = 1.30;                             // drag slicks
    });

    add("Flat-plane V8", "4.5 L exotic, 9000 rpm scream", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1}, {0.620, 0.624, 0.628, 0.618, 0.622, 0.630, 0.625, 0.619});
        s.litres = 4.5; s.boreStroke = 1.16; s.compression = 12.3; s.idle = 950; s.redline = 9000; s.inertia = 0.17;
        s.breath = 1.2; s.evo = 122; s.evc = 380; s.ivo = 340; s.ivc = 600;
        s.headerDia = 0.044;
        s.exhaust = {{0.85, 0.064, 11000, 0.98}, {0.30, 0.115, 5500, 0.95}, {0.45, 0.058, 11000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.25; s.steep = 1.15; s.crackle = 0.45;
        s.runnerLen = 0.24; s.inLevel = 0.42; s.mass = 1450; s.vmax = 325; s.gears = 7; s.shiftTime = 0.08;
        s.grip = 0.95; s.pedalTime = 0.16;
    });

    add("Exotic V10", "5.2 L, even-firing, two five-cylinder banks", [](EngineSpec& s) {
        s.cyl = layout(even(10), {0, 1}, {0.600, 0.606, 0.612, 0.597, 0.609, 0.603, 0.598, 0.614, 0.607, 0.601});
        s.litres = 5.2; s.boreStroke = 0.91; s.compression = 12.5; s.idle = 900; s.redline = 8700; s.inertia = 0.19;
        s.breath = 1.2; s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 600;
        s.headerDia = 0.042;
        s.exhaust = {{1.0, 0.066, 10000, 0.98}, {0.35, 0.125, 4500, 0.94}, {0.5, 0.060, 10000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.35; s.steep = 1.1; s.crackle = 0.6;
        s.inLevel = 0.42; s.mass = 1500; s.vmax = 325; s.gears = 7; s.shiftTime = 0.08;
        s.grip = 1.15; s.drive = Drive::All; s.pedalTime = 0.16;   // all-wheel drive
    });

    add("Grand Tourer V12", "6.5 L, silky, six cylinders per side", [](EngineSpec& s) {
        s.cyl = layout(even(12), {0, 1}, {0.575, 0.580, 0.586, 0.572, 0.588, 0.581, 0.577, 0.585, 0.583, 0.574, 0.590, 0.579});
        s.litres = 6.5; s.boreStroke = 1.2; s.compression = 12; s.idle = 850; s.redline = 8500; s.inertia = 0.24;
        s.breath = 1.15; s.evo = 124; s.evc = 378; s.ivo = 344; s.ivc = 596;
        s.headerDia = 0.042;
        s.exhaust = {{1.1, 0.066, 10000, 0.98}, {0.40, 0.130, 4500, 0.94}, {0.55, 0.060, 10000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.2; s.steep = 1.1; s.crackle = 0.4;
        s.inLevel = 0.45; s.mass = 1600; s.vmax = 340; s.gears = 7; s.shiftTime = 0.10;
        s.grip = 0.95; s.pedalTime = 0.17;
    });

    add("Grand Prix V10", "3.0 L race engine, 18,500 rpm", [](EngineSpec& s) {
        s.cyl = layout(even(10), {0, 1}, {0.420, 0.421, 0.422, 0.419, 0.420, 0.422, 0.421, 0.419, 0.422, 0.420});
        s.litres = 3.0; s.boreStroke = 2.3; s.compression = 13; s.rodRatio = 2.6; s.idle = 4200; s.redline = 18500; s.inertia = 0.036;
        s.breath = 1.35; s.evo = 112; s.evc = 396; s.ivo = 324; s.ivc = 612; s.burnVar = 0.05; s.burnDur = 60; s.friction = 1.7;
        s.headerDia = 0.050;
        s.exhaust = {{0.22, 0.074, 18000, 0.99}, {0.18, 0.078, 18000, 0.99}};
        s.steep = 1.4; s.exNoise = 0.8; s.crackle = 0.5; s.runnerLen = 0.13; s.plenum = 9; s.ductLen = 0.25;
        s.inLevel = 0.40; s.mechLevel = 0.14; s.gearWhine = 0.9; s.mass = 620; s.vmax = 350; s.gears = 7; s.spread = 3.1; s.shiftTime = 0.045;
        s.block = {{1400, 2900, 5200}};
        s.grip = 1.60; s.pedalTime = 0.12;
    });

    add("Air-cooled Flat-six", "3.6 L sports car, raspy, fan and valve clatter", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.40, 0.44, 0.52, 0.42, 0.47, 0.50});
        s.litres = 3.6; s.boreStroke = 1.31; s.compression = 11.3; s.idle = 850; s.redline = 7600; s.inertia = 0.15;
        s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 596; s.burnVar = 0.045;
        s.headerDia = 0.044;
        s.exhaust = {{0.55, 0.060, 9000, 0.97}, {0.32, 0.130, 3600, 0.93}, {0.35, 0.062, 9000, 0.97}};
        s.crossAfter = 1; s.crossMix = 0.6; s.steep = 1.1; s.crackle = 0.4;
        s.inLevel = 0.45; s.mechLevel = 0.30; s.mass = 1370; s.vmax = 300; s.gears = 6; s.shiftTime = 0.18;
        s.block = {{1100, 2400, 4300}};
        s.grip = 1.00;                             // engine over the driven wheels
    });

    add("Turbo Straight-six", "3.0 L big single turbo, blow-off valve", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.45, 0.42, 0.50, 0.44, 0.52, 0.47});
        s.litres = 3.0; s.boreStroke = 1.0; s.compression = 8.8; s.idle = 820; s.redline = 7800; s.inertia = 0.2;
        s.headerDia = 0.044;
        s.exhaust = {{0.18, 0.055, 3500, 0.82}, {1.8, 0.089, 7000, 0.97}, {0.45, 0.170, 3000, 0.94}, {0.55, 0.089, 8000, 0.97}};
        s.steep = 1.0; s.crackle = 0.7; s.exNoise = 1.2;
        s.blown = Blown::Turbo; s.boostBar = 1.4; s.spool = 1.35; s.bov = Valve::BlowOff; s.whistle = 1.2;
        s.inLevel = 0.40; s.mass = 1550; s.vmax = 300; s.gears = 6;
        s.grip = 0.85;
    });

    add("Rally Five-cylinder", "2.2 L turbo, offbeat warble, flutter, bangs", [](EngineSpec& s) {
        s.cyl = layout(even(5), {0}, {0.40, 0.52, 0.46, 0.58, 0.43});
        s.litres = 2.2; s.boreStroke = 0.94; s.compression = 8.0; s.idle = 1050; s.redline = 8000; s.inertia = 0.11;
        s.evo = 116; s.evc = 386; s.ivo = 334; s.ivc = 600; s.burnVar = 0.07;
        s.headerDia = 0.044;
        s.exhaust = {{0.16, 0.055, 5000, 0.86}, {1.7, 0.080, 10000, 0.98}, {0.5, 0.076, 10000, 0.98}};
        s.steep = 1.25; s.crackle = 1.0; s.exNoise = 1.2;
        s.blown = Blown::Turbo; s.boostBar = 1.5; s.spool = 1.2; s.bov = Valve::Flutter; s.whistle = 1.2; s.antilag = 0.8;
        s.inLevel = 0.45; s.gearWhine = 0.7; s.mass = 1150; s.vmax = 220; s.gears = 6; s.spread = 3.6; s.shiftTime = 0.12;
        s.grip = 0.95; s.squeal = 0.2; s.pedalTime = 0.14;
    });

    add("Hot Hatch Four", "2.0 L naturally aspirated, 8400 rpm", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.60, 0.64, 0.62, 0.66});
        s.litres = 2.0; s.boreStroke = 1.0; s.compression = 11.5; s.idle = 850; s.redline = 8400; s.inertia = 0.105;
        s.breath = 1.15; s.evo = 124; s.evc = 378; s.ivo = 344; s.ivc = 598;
        s.headerDia = 0.042;
        s.exhaust = {{1.9, 0.060, 8000, 0.97}, {0.45, 0.150, 3000, 0.93}, {0.40, 0.056, 8000, 0.97}};
        s.steep = 1.0; s.crackle = 0.3; s.inLevel = 0.60; s.mass = 1250; s.vmax = 235; s.gears = 6;
        s.grip = 0.65; s.drive = Drive::Front;       // front-wheel drive
    });

    add("Boxer Four Turbo", "2.5 L, unequal headers, that off-beat rumble", [](EngineSpec& s) {
        // One side's pulses travel almost a metre further before they reach the collector.
        s.cyl = layout(even(4), {0}, {0.50, 0.58, 1.35, 1.48});
        s.litres = 2.5; s.boreStroke = 1.26; s.compression = 8.4; s.idle = 780; s.redline = 6900; s.inertia = 0.165;
        s.burnVar = 0.06; s.headerDia = 0.044;
        s.exhaust = {{0.22, 0.055, 3500, 0.88}, {1.9, 0.076, 6500, 0.97}, {0.45, 0.165, 2600, 0.94}, {0.45, 0.076, 7000, 0.97}};
        s.steep = 0.9; s.crackle = 0.6;
        s.blown = Blown::Turbo; s.boostBar = 1.0; s.spool = 0.9; s.bov = Valve::BlowOff;
        s.inLevel = 0.32; s.mass = 1450; s.vmax = 250; s.gears = 6;
        s.grip = 1.05; s.drive = Drive::All;        // all-wheel drive
    });

    add("Twin-rotor Rotary", "1.3 L peripheral port, brapping idle", [](EngineSpec& s) {
        s.kind = Kind::Rotary;
        // Two rotors, three faces each. All faces of a rotor share one exhaust port.
        for (int r = 0; r < 2; ++r) for (int f = 0; f < 3; ++f)
            s.cyl.push_back({r * 180.0 + f * 360.0, 0, r ? 0.62 : 0.56, r});
        std::sort(s.cyl.begin(), s.cyl.end(), [](const CylSpec& a, const CylSpec& b) { return a.header < b.header; });
        s.litres = 1.3; s.compression = 9.4; s.idle = 1150; s.redline = 9200; s.inertia = 0.082; s.breath = 1.1;
        s.evo = 112; s.evc = 380; s.ivo = 338; s.ivc = 592; s.burnVar = 0.08; s.burnDur = 66;
        s.headerDia = 0.050;
        s.exhaust = {{1.7, 0.070, 11000, 0.98}, {0.35, 0.120, 6000, 0.95}, {0.35, 0.070, 11000, 0.98}};
        s.steep = 1.4; s.crackle = 0.8; s.exNoise = 1.2; s.inLevel = 0.45; s.mechLevel = 0.08;
        s.mass = 1200; s.vmax = 260; s.gears = 5; s.spread = 3.6;
        s.grip = 0.85; s.pedalTime = 0.16;
    });

    add("Cruiser V-twin", "1.8 L, 45 degree, uneven potato-potato beat", [](EngineSpec& s) {
        // A shared crankpin gives firing gaps of 315 and 405 degrees.
        s.cyl = layout({0, 315}, {0, 0}, {0.45, 0.62});
        s.litres = 1.8; s.boreStroke = 0.9; s.compression = 9.6; s.idle = 780; s.redline = 5600; s.inertia = 0.18;
        s.evo = 116; s.evc = 388; s.ivo = 332; s.ivc = 604; s.burnVar = 0.09;
        s.headerDia = 0.046;
        s.exhaust = {{0.50, 0.050, 12000, 0.98}, {0.45, 0.070, 9000, 0.96}, {0.08, 0.054, 12000, 0.99}};
        s.steep = 1.4; s.exNoise = 1.5; s.crackle = 0.35; s.inLevel = 0.35; s.mechLevel = 0.22;
        s.runnerLen = 0.16; s.plenum = 0.7; s.mass = 400; s.vmax = 185; s.gears = 6; s.spread = 3.3;
        s.block = {{700, 1500, 3100}};
        s.grip = 0.85; s.squeal = 0.7;
    });

    add("Superbike Four", "1.0 L, 14,000 rpm, race can", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.480, 0.484, 0.478, 0.486});
        s.litres = 1.0; s.boreStroke = 1.55; s.compression = 13; s.rodRatio = 2.0; s.idle = 1300; s.redline = 14000; s.inertia = 0.023;
        s.breath = 1.3; s.evo = 118; s.evc = 386; s.ivo = 334; s.ivc = 606; s.friction = 1.4;
        s.headerDia = 0.036;
        s.exhaust = {{0.70, 0.052, 13000, 0.98}, {0.30, 0.085, 6500, 0.95}, {0.08, 0.052, 13000, 0.99}};
        s.steep = 1.25; s.crackle = 0.6; s.runnerLen = 0.15; s.plenum = 2.2; s.ductLen = 0.3;
        s.inLevel = 0.55; s.mass = 270; s.vmax = 299; s.gears = 6; s.spread = 2.6; s.shiftTime = 0.055;
        s.block = {{1300, 2700, 4800}};
        s.grip = 1.00; s.squeal = 0.7; s.pedalTime = 0.13;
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
        s.steep = 1.2; s.crackle = 0.25; s.runnerLen = 0.12; s.plenum = 0.6; s.ductLen = 0.25;
        s.inLevel = 0.40; s.mechLevel = 0.20; s.mass = 180; s.vmax = 125; s.gears = 5; s.spread = 2.7; s.shiftTime = 0.09;
        s.block = {{1300, 2800, 5000}};
        s.grip = 0.60; s.squeal = 0; s.pedalTime = 0.12;
    });

    add("Semi-truck Diesel", "13 L turbo six, clatter and whistle", [](EngineSpec& s) {
        s.diesel = true;
        s.cyl = layout(even(6), {0}, {0.40, 0.45, 0.50, 0.42, 0.48, 0.52});
        s.litres = 13; s.boreStroke = 0.81; s.compression = 16.5; s.idle = 600; s.redline = 2150; s.inertia = 3.4;
        s.evo = 126; s.evc = 372; s.ivo = 348; s.ivc = 580; s.burnVar = 0.05; s.friction = 1.3;
        s.headerDia = 0.055;
        s.exhaust = {{0.25, 0.080, 2600, 0.85}, {2.2, 0.127, 5000, 0.97}, {0.9, 0.260, 2200, 0.93}, {1.6, 0.127, 5000, 0.97}};
        s.steep = 0.8; s.blown = Blown::Turbo; s.boostBar = 1.9; s.spool = 1.9; s.whistle = 1.8; s.plenum = 12;
        s.inLevel = 0.30; s.mechLevel = 0.62; s.mass = 17000; s.vmax = 105; s.gears = 9; s.spread = 7.5; s.shiftTime = 0.45;
        s.block = {{620, 1450, 2700}}; s.jake = true;   // compression-release brake
        s.grip = 0.35; s.pedalTime = 0.30;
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
    });

    add("Fart Engine", "100 cc natural gas single, one loose valve, no muffler", [](EngineSpec& s) {
        s.kind = Kind::TwoStroke;
        s.cyl = layout({0}, {0}, {0.05});
        s.litres = 0.10; s.compression = 7; s.idle = 1500; s.redline = 8000; s.inertia = 0.006; s.friction = 1.5;
        s.breath = 1.6; s.evo = 86; s.ivo = 116; s.burnVar = 0.25; s.burnDur = 60; s.flap = true;
        s.headerDia = 0.040;
        s.exhaust = {{0.10, 0.034, 2600, 0.90}, {0.05, 0.045, 2600, 0.90}};
        s.crackle = 0.4;
        s.runnerLen = 0.12; s.plenum = 0.6; s.ductLen = 0.25; s.inLevel = 0; s.mechLevel = 0;
        s.mass = 80; s.vmax = 40; s.gears = 3; s.spread = 3.4; s.shiftTime = 0.15; s.grip = 0.70; s.squeal = 0; s.pedalTime = 0.10;
    });

    add("1.9 TDI", "1.9 L pump-injector diesel, clatter and early boost", [](EngineSpec& s) {
        s.diesel = true;
        s.cyl = layout(even(4), {0}, {0.24, 0.20, 0.21, 0.25});    // fires 1-3-4-2 into a short log manifold
        s.litres = 1.9; s.boreStroke = 0.83; s.compression = 19; s.idle = 900; s.redline = 4700; s.inertia = 0.15;
        s.breath = 0.85; s.evo = 128; s.evc = 372; s.ivo = 348; s.ivc = 578; s.burnVar = 0.05;
        s.headerDia = 0.036;
        s.exhaust = {{0.15, 0.045, 2800, 0.84}, {1.9, 0.055, 5500, 0.97}, {0.50, 0.160, 2400, 0.93}, {0.60, 0.054, 6000, 0.97}};
        s.steep = 0.8; s.blown = Blown::Turbo; s.boostBar = 1.2; s.spool = 0.75; s.whistle = 1.4;
        s.inLevel = 0.32; s.mechLevel = 0.50;
        s.mass = 1350; s.vmax = 255; s.gears = 6; s.spread = 5.6; s.shiftTime = 0.25;    // long gears: tops out near 200 km/h
        s.block = {{800, 1750, 3300}};
        s.grip = 0.65; s.drive = Drive::Front;       // front-wheel drive
    });


    add("Ferrari 360 V8", "3.6 L flat-plane, five valves, gated six-speed", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1}, {0.55, 0.58, 0.56, 0.60, 0.57, 0.59, 0.55, 0.58});
        s.litres = 3.6; s.boreStroke = 1.08; s.compression = 11.2; s.idle = 1000; s.redline = 8500; s.inertia = 0.14;
        s.breath = 1.15; s.evo = 124; s.evc = 378; s.ivo = 346; s.ivc = 594; s.burnVar = 0.04; s.vvt = 12;
        s.headerDia = 0.042;
        s.exhaust = {{0.75, 0.060, 10000, 0.98}, {0.35, 0.115, 5000, 0.95}, {0.45, 0.058, 10000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.3; s.steep = 1.15; s.crackle = 0.5;
        s.inLevel = 0.45; s.mass = 1390; s.vmax = 295; s.gears = 6; s.shiftTime = 0.28; s.pedalTime = 0.18;
        s.ratios = {3.29, 2.16, 1.61, 1.27, 1.03, 0.85};
        s.grip = 0.95; s.limitStyle = Limit::Fuel;
    });

    add("2JZ-GTE Turbo", "3.0 L sequential twins, cast-iron six", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.38, 0.42, 0.46, 0.40, 0.48, 0.44});
        s.litres = 3.0; s.boreStroke = 1.0; s.compression = 8.5; s.idle = 800; s.redline = 6800; s.inertia = 0.21;
        s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 596; s.burnVar = 0.04; s.vvt = 14;
        s.headerDia = 0.044;
        s.exhaust = {{0.16, 0.050, 3500, 0.84}, {1.6, 0.076, 8000, 0.97}, {0.45, 0.150, 3000, 0.94}, {0.55, 0.076, 8000, 0.97}};
        s.steep = 1.0; s.crackle = 0.5; s.exNoise = 1.1;
        s.blown = Blown::Turbo; s.boostBar = 0.85; s.spool = 1.15; s.bov = Valve::BlowOff; s.whistle = 1.1;
        s.inLevel = 0.40; s.mass = 1510; s.vmax = 280; s.gears = 6; s.grip = 0.90; s.cdA = 0.63;
        s.ratios = {3.27, 2.05, 1.43, 1.00, 0.79, 0.64};
        s.limitStyle = Limit::Fuel;
    });

    add("RB26DETT", "2.6 L parallel twins, six throttle bodies, AWD", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.42, 0.45, 0.48, 0.44, 0.50, 0.46});
        s.litres = 2.6; s.boreStroke = 1.17; s.compression = 8.5; s.idle = 800; s.redline = 8000; s.inertia = 0.18;
        s.breath = 1.1; s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 596; s.burnVar = 0.04;
        s.headerDia = 0.044;
        s.exhaust = {{0.15, 0.048, 3500, 0.84}, {1.5, 0.070, 7500, 0.97}, {0.40, 0.140, 3000, 0.94}, {0.50, 0.070, 7500, 0.97}};
        s.steep = 1.05; s.crackle = 0.45; s.exNoise = 1.1;
        s.blown = Blown::Turbo; s.boostBar = 0.7; s.spool = 0.95; s.bov = Valve::BlowOff; s.whistle = 1.2;
        s.inLevel = 0.55; s.mechLevel = 0.25; s.mass = 1560; s.vmax = 265; s.gears = 6;
        s.grip = 1.25; s.drive = Drive::All; s.limitStyle = Limit::Fuel;
    });

    add("Honda F20C", "2.0 L, VTEC at 6000, the 9000-rpm S2000 four", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.56, 0.62, 0.66, 0.60});
        s.litres = 2.0; s.boreStroke = 1.04; s.compression = 11.0; s.idle = 850; s.redline = 8800; s.inertia = 0.11;
        s.breath = 1.2; s.evo = 122; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.035; s.vtecAt = 6000;
        s.headerDia = 0.042;
        s.exhaust = {{1.35, 0.056, 9000, 0.98}, {0.35, 0.130, 4000, 0.94}, {0.40, 0.054, 9000, 0.98}};
        s.steep = 1.1; s.crackle = 0.35; s.inLevel = 0.60;
        s.mass = 1260; s.vmax = 242; s.gears = 6; s.grip = 0.95; s.pedalTime = 0.15;
        s.ratios = {3.209, 2.095, 1.535, 1.147, 0.972, 0.771};
        s.limitStyle = Limit::Fuel;
    });

    add("Yamaha R1 CP4", "1.0 L crossplane four, 270-180-90-180 firing", [](EngineSpec& s) {
        // Gaps of 270, 180, 90 and 180 degrees: that uneven rhythm is the crossplane sound.
        s.cyl = layout({0, 270, 450, 540}, {0}, {0.50, 0.54, 0.48, 0.52});
        s.litres = 1.0; s.boreStroke = 1.49; s.compression = 13; s.rodRatio = 2.0; s.idle = 1350; s.redline = 14000; s.inertia = 0.024;
        s.breath = 1.3; s.evo = 118; s.evc = 388; s.ivo = 334; s.ivc = 606; s.friction = 1.5;
        s.headerDia = 0.036;
        s.exhaust = {{0.65, 0.052, 13000, 0.98}, {0.28, 0.082, 6500, 0.95}, {0.08, 0.052, 13000, 0.99}};
        s.steep = 1.3; s.crackle = 0.7; s.runnerLen = 0.15; s.plenum = 2.0; s.ductLen = 0.3;
        s.inLevel = 0.60; s.mass = 206; s.vmax = 299; s.gears = 6; s.spread = 2.6; s.shiftTime = 0.055;
        s.block = {{1400, 2900, 5200}};
        s.grip = 1.05; s.squeal = 0.7; s.pedalTime = 0.13;
    });

    add("Triumph 765 Triple", "765 cc inline-three, 12,400 rpm", [](EngineSpec& s) {
        s.cyl = layout(even(3), {0}, {0.46, 0.50, 0.48});
        s.litres = 0.765; s.boreStroke = 1.45; s.compression = 13.25; s.idle = 1200; s.redline = 12400; s.inertia = 0.018;
        s.breath = 1.28; s.evo = 120; s.evc = 386; s.ivo = 336; s.ivc = 604; s.friction = 1.4;
        s.headerDia = 0.038;
        s.exhaust = {{0.60, 0.050, 12000, 0.98}, {0.30, 0.080, 6000, 0.95}, {0.08, 0.050, 12000, 0.99}};
        s.steep = 1.25; s.crackle = 0.6; s.runnerLen = 0.16; s.plenum = 1.8; s.ductLen = 0.28;
        s.inLevel = 0.55; s.mass = 166; s.vmax = 225; s.gears = 6; s.spread = 2.7; s.shiftTime = 0.06;
        s.block = {{1200, 2500, 4600}};
        s.grip = 1.00; s.squeal = 0.7; s.pedalTime = 0.13;
    });

    add("Aprilia RSV4", "1.1 L 65-degree V4, 11,000 rpm", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0, 1}, {0.48, 0.52, 0.50, 0.54});
        s.litres = 1.1; s.boreStroke = 1.55; s.compression = 13.6; s.idle = 1400; s.redline = 11000; s.inertia = 0.030;
        s.breath = 1.28; s.evo = 116; s.evc = 390; s.ivo = 332; s.ivc = 608; s.friction = 1.45;
        s.headerDia = 0.040;
        s.exhaust = {{0.70, 0.054, 13000, 0.98}, {0.25, 0.085, 6500, 0.95}, {0.08, 0.054, 13000, 0.99}};
        s.steep = 1.3; s.crackle = 0.7; s.runnerLen = 0.15; s.plenum = 2.2; s.ductLen = 0.3;
        s.inLevel = 0.55; s.mass = 202; s.vmax = 280; s.gears = 6; s.spread = 2.7; s.shiftTime = 0.06;
        s.block = {{1300, 2700, 4800}};
        s.grip = 1.05; s.squeal = 0.7; s.pedalTime = 0.13;
    });

    add("Kawasaki H2 SC", "1.0 L, gear-driven centrifugal supercharger", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.50, 0.53, 0.51, 0.54});
        s.litres = 1.0; s.boreStroke = 1.38; s.compression = 8.5; s.idle = 1400; s.redline = 14000; s.inertia = 0.028;
        s.breath = 1.25; s.evo = 118; s.evc = 388; s.ivo = 334; s.ivc = 604; s.friction = 1.5;
        s.headerDia = 0.040;
        s.exhaust = {{0.70, 0.055, 13000, 0.98}, {0.30, 0.090, 6500, 0.95}, {0.10, 0.055, 13000, 0.99}};
        s.steep = 1.3; s.crackle = 0.5; s.runnerLen = 0.14; s.plenum = 3.0; s.ductLen = 0.3;
        s.blown = Blown::Centrifugal; s.boostBar = 1.4; s.whistle = 1.5; s.inLevel = 0.50;
        s.mass = 238; s.vmax = 299; s.gears = 6; s.spread = 2.7; s.shiftTime = 0.055;
        s.block = {{1400, 3000, 5400}};
        s.grip = 1.10; s.squeal = 0.7; s.pedalTime = 0.13; s.limitStyle = Limit::Fuel;
    });

    add("13B-REW Turbo", "1.3 L sequential-twin rotary, RX-7 FD", [](EngineSpec& s) {
        s.kind = Kind::Rotary;
        for (int r = 0; r < 2; ++r) for (int f = 0; f < 3; ++f)
            s.cyl.push_back({r * 180.0 + f * 360.0, 0, r ? 0.62 : 0.56, r});
        std::sort(s.cyl.begin(), s.cyl.end(), [](const CylSpec& a, const CylSpec& b) { return a.header < b.header; });
        s.litres = 1.3; s.compression = 9.0; s.idle = 1250; s.redline = 8500; s.inertia = 0.080; s.breath = 1.05;
        s.evo = 118; s.evc = 380; s.ivo = 340; s.ivc = 594; s.burnVar = 0.08; s.burnDur = 68;
        s.headerDia = 0.050;
        s.exhaust = {{0.18, 0.050, 5000, 0.90}, {1.6, 0.070, 10000, 0.98}, {0.40, 0.130, 5500, 0.95}, {0.40, 0.070, 10000, 0.98}};
        s.steep = 1.4; s.crackle = 1.0; s.exNoise = 1.2;
        s.blown = Blown::Turbo; s.boostBar = 0.85; s.spool = 1.25; s.whistle = 1.2;
        s.inLevel = 0.45; s.mechLevel = 0.10;
        s.mass = 1280; s.vmax = 250; s.gears = 5; s.spread = 3.8;
        s.grip = 0.85; s.pedalTime = 0.16; s.limitStyle = Limit::Fuel;
    });

    add("20B Three-rotor", "2.0 L triple rotary, Cosmo elegance", [](EngineSpec& s) {
        s.kind = Kind::Rotary;
        for (int r = 0; r < 3; ++r) for (int f = 0; f < 3; ++f)
            s.cyl.push_back({r * 180.0 + f * 360.0, 0, 0.56 + 0.03 * r, r});
        std::sort(s.cyl.begin(), s.cyl.end(), [](const CylSpec& a, const CylSpec& b) { return a.header < b.header; });
        s.litres = 2.0; s.compression = 9.0; s.idle = 950; s.redline = 8000; s.inertia = 0.11; s.breath = 1.1;
        s.evo = 120; s.evc = 378; s.ivo = 342; s.ivc = 596; s.burnVar = 0.06; s.burnDur = 66;
        s.headerDia = 0.052;
        s.exhaust = {{1.5, 0.066, 10000, 0.98}, {0.35, 0.120, 5500, 0.95}, {0.40, 0.066, 10000, 0.98}};
        s.steep = 1.35; s.crackle = 0.7; s.exNoise = 1.1;
        s.blown = Blown::Turbo; s.boostBar = 0.7; s.spool = 1.4; s.whistle = 1.0;
        s.inLevel = 0.45; s.mechLevel = 0.10;
        s.mass = 1600; s.vmax = 235; s.gears = 4; s.spread = 3.4;
        s.grip = 0.85; s.pedalTime = 0.18; s.limitStyle = Limit::Fuel;
    });

    add("LS7 Corvette V8", "7.0 L dry-sump small-block, hand-built", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.68, 0.82, 0.72, 0.90, 0.76, 0.70, 0.86, 0.80});
        s.litres = 7.0; s.boreStroke = 1.15; s.compression = 11; s.idle = 750; s.redline = 7100; s.inertia = 0.36;
        s.breath = 1.1; s.evo = 118; s.evc = 384; s.ivo = 338; s.ivc = 600; s.burnVar = 0.04;
        s.headerDia = 0.050;
        s.exhaust = {{1.4, 0.064, 9000, 0.97}, {0.30, 0.140, 3500, 0.94}, {0.55, 0.060, 9000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.4; s.steep = 1.0; s.crackle = 0.4;
        s.inLevel = 0.35; s.mass = 1422; s.vmax = 318; s.gears = 6; s.shiftTime = 0.25;
        s.grip = 1.05; s.pedalTime = 0.18; s.limitStyle = Limit::Fuel;
    });

    add("Coyote 5.0 V8", "5.0 L quad-cam, twin independent VVT", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.60, 0.74, 0.66, 0.80, 0.70, 0.63, 0.77, 0.69});
        s.litres = 5.0; s.boreStroke = 1.09; s.compression = 12; s.idle = 700; s.redline = 7500; s.inertia = 0.30;
        s.breath = 1.15; s.evo = 120; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.04; s.vvt = 28;
        s.headerDia = 0.046;
        s.exhaust = {{1.2, 0.062, 9000, 0.97}, {0.40, 0.130, 4000, 0.94}, {0.50, 0.058, 9000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.35; s.steep = 1.05; s.crackle = 0.45;
        s.inLevel = 0.45; s.mass = 1655; s.vmax = 250; s.gears = 6;
        s.grip = 0.90; s.pedalTime = 0.17; s.limitStyle = Limit::Fuel;
    });

    add("Hellcat HEMI SC", "6.2 L supercharged HEMI, eight-speed auto", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.62, 0.78, 0.68, 0.84, 0.73, 0.65, 0.81, 0.71});
        s.litres = 6.2; s.boreStroke = 1.14; s.compression = 9.5; s.idle = 650; s.redline = 6200; s.inertia = 0.40;
        s.breath = 1.05; s.evo = 116; s.evc = 386; s.ivo = 334; s.ivc = 602; s.burnVar = 0.05; s.vvt = 20;
        s.headerDia = 0.050;
        s.exhaust = {{1.3, 0.070, 8000, 0.97}, {0.45, 0.155, 2800, 0.93}, {0.60, 0.066, 8000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.45; s.steep = 1.1; s.crackle = 0.55; s.exNoise = 1.1;
        s.blown = Blown::Roots; s.boostBar = 0.8; s.whistle = 1.5; s.inLevel = 0.65;
        s.deact = true;
        s.converter = true;
        s.launchCtl = true; s.launchAt = 0.38;
        s.mass = 2080; s.vmax = 327; s.gears = 8; s.spread = 5.2; s.shiftTime = 0.30;
        s.grip = 0.95; s.pedalTime = 0.20; s.limitStyle = Limit::Fuel;
    });

    add("AMG 6.2 V8", "6.2 L hand-built, throttle blips on shifts", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.62, 0.76, 0.66, 0.82, 0.71, 0.64, 0.79, 0.70});
        s.litres = 6.2; s.boreStroke = 1.08; s.compression = 11.3; s.idle = 700; s.redline = 7200; s.inertia = 0.35;
        s.breath = 1.12; s.evo = 120; s.evc = 382; s.ivo = 340; s.ivc = 600; s.burnVar = 0.045;
        s.headerDia = 0.048;
        s.exhaust = {{1.2, 0.066, 9000, 0.97}, {0.35, 0.140, 3600, 0.94}, {0.50, 0.062, 9000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.4; s.steep = 1.15; s.crackle = 0.6;
        s.inLevel = 0.50; s.mass = 1775; s.vmax = 280; s.gears = 7; s.shiftTime = 0.09;
        s.grip = 1.00; s.pedalTime = 0.17; s.launchCtl = true; s.launchAt = 0.40; s.limitStyle = Limit::Soft;
    });

    add("BMW S65 V8", "4.0 L flat-plane, 8400 rpm, titanium rods", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1}, {0.58, 0.60, 0.56, 0.62, 0.59, 0.61, 0.57, 0.60});
        s.litres = 4.0; s.boreStroke = 1.22; s.compression = 12; s.idle = 950; s.redline = 8400; s.inertia = 0.17;
        s.breath = 1.18; s.evo = 124; s.evc = 380; s.ivo = 342; s.ivc = 600; s.burnVar = 0.04; s.vvt = 30;
        s.headerDia = 0.044;
        s.exhaust = {{0.90, 0.060, 11000, 0.98}, {0.30, 0.120, 5000, 0.95}, {0.45, 0.056, 11000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.3; s.steep = 1.15; s.crackle = 0.5;
        s.inLevel = 0.45; s.mass = 1655; s.vmax = 250; s.gears = 7; s.shiftTime = 0.08;
        s.grip = 1.00; s.pedalTime = 0.16; s.launchCtl = true; s.launchAt = 0.42; s.limitStyle = Limit::Soft;
    });

    add("BMW S54 Six", "3.2 L naturally aspirated, VANOS six", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.48, 0.52, 0.50, 0.54, 0.49, 0.53});
        s.litres = 3.2; s.boreStroke = 0.96; s.compression = 11.5; s.idle = 900; s.redline = 8000; s.inertia = 0.19;
        s.breath = 1.12; s.evo = 122; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.04; s.vvt = 24;
        s.headerDia = 0.044;
        s.exhaust = {{0.16, 0.052, 4000, 0.88}, {1.7, 0.076, 8000, 0.97}, {0.45, 0.150, 3200, 0.94}, {0.50, 0.076, 8000, 0.97}};
        s.steep = 1.05; s.crackle = 0.45;
        s.inLevel = 0.50; s.mechLevel = 0.25; s.mass = 1595; s.vmax = 250; s.gears = 6;
        s.grip = 0.95; s.limitStyle = Limit::Fuel;
    });

    add("BMW N54 Turbo", "3.0 L twin-turbo, direct injection, recirculating valves", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.44, 0.48, 0.46, 0.50, 0.45, 0.49});
        s.litres = 3.0; s.boreStroke = 0.94; s.compression = 10.2; s.idle = 700; s.redline = 7000; s.inertia = 0.20;
        s.breath = 1.05; s.evo = 124; s.evc = 378; s.ivo = 344; s.ivc = 596; s.burnVar = 0.04;
        s.headerDia = 0.044;
        s.exhaust = {{0.16, 0.052, 3800, 0.85}, {1.6, 0.080, 7500, 0.97}, {0.40, 0.155, 3000, 0.94}, {0.50, 0.080, 7500, 0.97}};
        s.steep = 1.05; s.crackle = 0.7;
        s.blown = Blown::Turbo; s.boostBar = 0.6; s.spool = 0.85; s.whistle = 1.1;
        s.inLevel = 0.40; s.mass = 1630; s.vmax = 250; s.gears = 6;
        s.grip = 0.90; s.limitStyle = Limit::Soft;
    });

    add("VW VR6", "2.8 L narrow-angle, one-side exhaust growl", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.35, 0.45, 0.55, 0.50, 0.42, 0.38});
        s.litres = 2.8; s.boreStroke = 0.90; s.compression = 10.8; s.idle = 750; s.redline = 6800; s.inertia = 0.16;
        s.breath = 1.0; s.evo = 124; s.evc = 378; s.ivo = 344; s.ivc = 594; s.burnVar = 0.05; s.vvt = 12;
        s.headerDia = 0.042;
        s.exhaust = {{1.1, 0.060, 8000, 0.97}, {0.40, 0.140, 3200, 0.94}, {0.45, 0.056, 8000, 0.97}};
        s.steep = 1.05; s.crackle = 0.5; s.inLevel = 0.50;
        s.mass = 1280; s.vmax = 235; s.gears = 5;
        s.grip = 0.65; s.drive = Drive::Front; s.limitStyle = Limit::Fuel;
    });

    add("VW 2.0 TSI", "2.0 L direct-injection turbo, DSG shifts", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.20, 0.22, 0.21, 0.23});
        s.litres = 2.0; s.boreStroke = 0.89; s.compression = 9.6; s.idle = 800; s.redline = 6800; s.inertia = 0.12;
        s.breath = 1.05; s.evo = 126; s.evc = 376; s.ivo = 346; s.ivc = 592; s.burnVar = 0.04;
        s.headerDia = 0.040;
        s.exhaust = {{0.15, 0.050, 3200, 0.82}, {1.6, 0.065, 7000, 0.97}, {0.40, 0.150, 2800, 0.93}, {0.45, 0.065, 7000, 0.97}};
        s.steep = 1.0; s.crackle = 0.65;
        s.blown = Blown::Turbo; s.boostBar = 1.1; s.spool = 0.8; s.whistle = 1.0;
        s.inLevel = 0.42; s.mass = 1350; s.vmax = 250; s.gears = 6; s.shiftTime = 0.09;
        s.grip = 0.70; s.drive = Drive::Front; s.launchCtl = true; s.launchAt = 0.35; s.limitStyle = Limit::Fuel;
    });

    add("Ford Barra Turbo", "4.0 L big single turbo six, Aussie muscle", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.46, 0.50, 0.48, 0.52, 0.47, 0.51});
        s.litres = 4.0; s.boreStroke = 0.93; s.compression = 8.5; s.idle = 750; s.redline = 6500; s.inertia = 0.27;
        s.breath = 1.05; s.evo = 124; s.evc = 378; s.ivo = 344; s.ivc = 596; s.burnVar = 0.04;
        s.headerDia = 0.048;
        s.exhaust = {{0.20, 0.060, 3200, 0.82}, {1.8, 0.089, 7000, 0.97}, {0.50, 0.170, 2800, 0.94}, {0.60, 0.089, 7000, 0.97}};
        s.steep = 1.05; s.crackle = 0.5;
        s.blown = Blown::Turbo; s.boostBar = 0.9; s.spool = 1.5; s.bov = Valve::BlowOff; s.whistle = 1.3;
        s.inLevel = 0.40; s.mass = 1700; s.vmax = 250; s.gears = 6;
        s.grip = 0.95; s.limitStyle = Limit::Fuel;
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
        s.jake = true; s.inLevel = 0.30; s.mechLevel = 0.70;
        s.mass = 2600; s.vmax = 165; s.gears = 5; s.spread = 4.5; s.shiftTime = 0.35;
        s.block = {{600, 1400, 2600}};
        s.grip = 0.55; s.pedalTime = 0.25; s.limitStyle = Limit::Fuel;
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
        s.inLevel = 0.32; s.mechLevel = 0.65;
        s.mass = 3600; s.vmax = 180; s.gears = 6; s.spread = 4.8; s.shiftTime = 0.30;
        s.block = {{550, 1300, 2500}};
        s.grip = 0.50; s.pedalTime = 0.28; s.limitStyle = Limit::Fuel;
    });

    add("Chevy 350 V8", "5.7 L carburettor small-block, lopey cam", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.62, 0.80, 0.70, 0.88, 0.74, 0.66, 0.84, 0.78});
        s.litres = 5.7; s.boreStroke = 1.23; s.compression = 10.5; s.idle = 700; s.redline = 6000; s.inertia = 0.28;
        s.breath = 1.05; s.evo = 118; s.evc = 390; s.ivo = 330; s.ivc = 606; s.burnVar = 0.09;
        s.headerDia = 0.046;
        s.exhaust = {{1.5, 0.062, 8500, 0.97}, {0.45, 0.145, 3000, 0.93}, {0.50, 0.058, 8500, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.4; s.steep = 1.0; s.crackle = 0.25;
        s.inLevel = 0.45; s.mechLevel = 0.25;
        s.mass = 1500; s.vmax = 210; s.gears = 4; s.shiftTime = 0.30;
        s.grip = 0.85; s.pedalTime = 0.20;
    });

    add("Lexus 1UZ V8", "4.0 L quad-cam silk, automatic smoothness", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.54, 0.66, 0.60, 0.70, 0.62, 0.57, 0.68, 0.63});
        s.litres = 4.0; s.boreStroke = 1.06; s.compression = 10.4; s.idle = 650; s.redline = 6500; s.inertia = 0.28;
        s.breath = 1.05; s.evo = 126; s.evc = 376; s.ivo = 346; s.ivc = 594; s.burnVar = 0.03; s.vvt = 12;
        s.headerDia = 0.042;
        s.exhaust = {{1.2, 0.060, 7000, 0.97}, {0.50, 0.150, 2600, 0.93}, {0.60, 0.056, 7000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.45; s.steep = 0.9; s.crackle = 0.15;
        s.converter = true;
        s.inLevel = 0.50; s.mechLevel = 0.12;
        s.mass = 1750; s.vmax = 250; s.gears = 4; s.spread = 3.2; s.shiftTime = 0.35;
        s.grip = 0.85; s.limitStyle = Limit::Soft;
    });

    add("Nissan VQ35 V6", "3.5 L 60-degree V6, variable intake cam", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.44, 0.48, 0.46, 0.50, 0.45, 0.49});
        s.litres = 3.5; s.boreStroke = 1.17; s.compression = 10.3; s.idle = 750; s.redline = 7000; s.inertia = 0.17;
        s.breath = 1.1; s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.04; s.vvt = 28;
        s.headerDia = 0.044;
        s.exhaust = {{0.55, 0.055, 9000, 0.97}, {0.35, 0.125, 4000, 0.94}, {0.40, 0.052, 9000, 0.97}};
        s.crossAfter = 1; s.crossMix = 0.4; s.steep = 1.05; s.crackle = 0.4;
        s.inLevel = 0.50; s.mass = 1450; s.vmax = 250; s.gears = 6;
        s.grip = 0.95; s.limitStyle = Limit::Soft;
    });

    add("Honda NSX V6", "3.2 L VTEC V6, titanium rods, 8000 rpm", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.42, 0.46, 0.44, 0.48, 0.43, 0.47});
        s.litres = 3.2; s.boreStroke = 1.41; s.compression = 10.2; s.idle = 900; s.redline = 8000; s.inertia = 0.14;
        s.breath = 1.15; s.evo = 122; s.evc = 382; s.ivo = 340; s.ivc = 600; s.burnVar = 0.04; s.vtecAt = 5800;
        s.headerDia = 0.042;
        s.exhaust = {{0.60, 0.056, 9500, 0.97}, {0.30, 0.115, 4200, 0.94}, {0.40, 0.052, 9500, 0.97}};
        s.crossAfter = 1; s.crossMix = 0.4; s.steep = 1.1; s.crackle = 0.35;
        s.inLevel = 0.55; s.mass = 1400; s.vmax = 270; s.gears = 6;
        s.grip = 1.00; s.pedalTime = 0.16; s.limitStyle = Limit::Fuel;
    });

    add("Alfa Busso V6", "3.0 L 60-degree, the singing Italian six", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.44, 0.48, 0.42, 0.50, 0.45, 0.47});
        s.litres = 3.0; s.boreStroke = 1.29; s.compression = 10.0; s.idle = 800; s.redline = 7000; s.inertia = 0.16;
        s.breath = 1.08; s.evo = 120; s.evc = 384; s.ivo = 338; s.ivc = 602; s.burnVar = 0.05;
        s.headerDia = 0.042;
        s.exhaust = {{0.65, 0.055, 9000, 0.97}, {0.32, 0.120, 4000, 0.94}, {0.42, 0.052, 9000, 0.97}};
        s.crossAfter = 1; s.crossMix = 0.5; s.steep = 1.1; s.crackle = 0.5;
        s.inLevel = 0.55; s.mechLevel = 0.25;
        s.mass = 1450; s.vmax = 250; s.gears = 5;
        s.grip = 0.90; s.pedalTime = 0.18;
    });

    add("Porsche GT3 Flat-6", "4.0 L naturally aspirated, 9000 rpm, ITBs", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.40, 0.44, 0.42, 0.46, 0.41, 0.45});
        s.litres = 4.0; s.boreStroke = 1.25; s.compression = 13.3; s.idle = 950; s.redline = 9000; s.inertia = 0.18;
        s.breath = 1.25; s.evo = 126; s.evc = 380; s.ivo = 344; s.ivc = 600; s.burnVar = 0.035; s.vvt = 18;
        s.headerDia = 0.044;
        s.exhaust = {{0.50, 0.058, 12000, 0.98}, {0.28, 0.100, 6000, 0.95}, {0.35, 0.055, 12000, 0.98}};
        s.crossAfter = 1; s.crossMix = 0.5; s.steep = 1.3; s.crackle = 0.5;
        s.inLevel = 0.65; s.mechLevel = 0.30;
        s.mass = 1435; s.vmax = 318; s.gears = 7; s.shiftTime = 0.07; s.cdA = 0.72;
        s.grip = 1.25; s.pedalTime = 0.15; s.launchCtl = true; s.launchAt = 0.45; s.limitStyle = Limit::Soft;
    });

    add("Porsche 911 Turbo", "3.8 L twin-turbo flat-six, AWD launch", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.38, 0.42, 0.40, 0.44, 0.39, 0.43});
        s.litres = 3.8; s.boreStroke = 1.34; s.compression = 9.8; s.idle = 800; s.redline = 7200; s.inertia = 0.22;
        s.breath = 1.12; s.evo = 124; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.04; s.vvt = 16;
        s.headerDia = 0.046;
        s.exhaust = {{0.20, 0.055, 3800, 0.84}, {1.4, 0.070, 8000, 0.97}, {0.40, 0.140, 3200, 0.94}, {0.45, 0.070, 8000, 0.97}};
        s.steep = 1.1; s.crackle = 0.4;
        s.blown = Blown::Turbo; s.boostBar = 1.6; s.spool = 1.3; s.whistle = 1.3;
        s.inLevel = 0.42; s.mass = 1595; s.vmax = 330; s.gears = 7; s.shiftTime = 0.07;
        s.grip = 1.35; s.drive = Drive::All; s.launchCtl = true; s.launchAt = 0.40; s.limitStyle = Limit::Fuel;
    });

    add("Jaguar XK Six", "3.8 L twin-cam straight six, 1950s", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.52, 0.56, 0.54, 0.58, 0.53, 0.57});
        s.litres = 3.8; s.boreStroke = 0.82; s.compression = 9.0; s.idle = 700; s.redline = 5500; s.inertia = 0.24;
        s.breath = 0.95; s.evo = 126; s.evc = 374; s.ivo = 346; s.ivc = 592; s.burnVar = 0.07;
        s.headerDia = 0.045;
        s.exhaust = {{0.80, 0.060, 7500, 0.97}, {0.40, 0.140, 3000, 0.94}, {0.60, 0.056, 7500, 0.97}};
        s.steep = 0.95; s.crackle = 0.15;
        s.inLevel = 0.45; s.mechLevel = 0.30;
        s.mass = 1220; s.vmax = 240; s.gears = 4; s.shiftTime = 0.35;
        s.grip = 0.85; s.pedalTime = 0.22;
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
        s.inLevel = 0.42; s.mass = 1550; s.vmax = 250; s.gears = 8; s.spread = 5.0; s.shiftTime = 0.30;
        s.grip = 1.00; s.limitStyle = Limit::Soft;
    });

    add("AMG 2.0 Turbo Four", "2.0 L, the strongest series four, big turbo", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.20, 0.23, 0.22, 0.24});
        s.litres = 2.0; s.boreStroke = 0.90; s.compression = 9.0; s.idle = 850; s.redline = 7200; s.inertia = 0.13;
        s.breath = 1.1; s.evo = 124; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.045; s.vvt = 24;
        s.headerDia = 0.042;
        s.exhaust = {{0.14, 0.048, 3000, 0.80}, {1.5, 0.065, 8000, 0.97}, {0.40, 0.145, 2800, 0.94}, {0.45, 0.065, 8000, 0.97}};
        s.steep = 1.1; s.crackle = 0.85; s.exNoise = 1.3;
        s.blown = Blown::Turbo; s.boostBar = 1.8; s.spool = 1.5; s.bov = Valve::BlowOff; s.whistle = 1.4;
        s.inLevel = 0.45; s.mass = 1550; s.vmax = 270; s.gears = 8; s.shiftTime = 0.08;
        s.grip = 1.20; s.drive = Drive::All; s.launchCtl = true; s.launchAt = 0.38; s.limitStyle = Limit::Fuel;
    });

    add("Mach IV Triple", "750 cc two-stroke triple, three silencers", [](EngineSpec& s) {
        s.kind = Kind::TwoStroke;
        s.cyl = layout({0, 120, 240}, {0, 1, 2}, {0.16, 0.18, 0.17});
        s.litres = 0.75; s.boreStroke = 1.16; s.compression = 7.5; s.idle = 1200; s.redline = 7500; s.inertia = 0.045;
        s.breath = 1.5; s.evo = 84; s.ivo = 112; s.burnVar = 0.09; s.burnDur = 48; s.friction = 1.6;
        s.headerDia = 0.042;
        s.exhaust = {{0.22, 0.050, 12000, 0.99}, {0.18, 0.075, 12000, 0.99}, {0.20, 0.105, 12000, 0.99},
                     {0.10, 0.060, 12000, 0.99}, {0.20, 0.028, 12000, 0.98}, {0.20, 0.040, 7500, 0.96}};
        s.steep = 1.3; s.crackle = 0.3; s.runnerLen = 0.13; s.plenum = 0.8; s.ductLen = 0.25;
        s.inLevel = 0.45; s.mechLevel = 0.25;
        s.mass = 205; s.vmax = 200; s.gears = 5; s.spread = 3.0; s.shiftTime = 0.12;
        s.block = {{1200, 2600, 4800}};
        s.grip = 0.80; s.squeal = 0.5; s.pedalTime = 0.12;
    });

    add("GP250 Two-stroke", "250 cc Grand Prix twin, chambers at 11,500", [](EngineSpec& s) {
        s.kind = Kind::TwoStroke;
        s.cyl = layout({0, 180}, {0, 1}, {0.16, 0.17});
        s.litres = 0.25; s.boreStroke = 0.99; s.compression = 8.0; s.idle = 1800; s.redline = 11500; s.inertia = 0.012;
        s.breath = 1.6; s.evo = 88; s.ivo = 118; s.burnVar = 0.08; s.burnDur = 42; s.friction = 1.6;
        s.headerDia = 0.038;
        s.exhaust = {{0.18, 0.045, 14000, 0.99}, {0.15, 0.065, 14000, 0.99}, {0.18, 0.095, 14000, 0.99},
                     {0.09, 0.055, 14000, 0.99}, {0.18, 0.024, 14000, 0.98}, {0.16, 0.032, 8000, 0.97}};
        s.steep = 1.3; s.crackle = 0.35; s.runnerLen = 0.11; s.plenum = 0.5; s.ductLen = 0.22;
        s.inLevel = 0.40; s.mechLevel = 0.25;
        s.mass = 110; s.vmax = 220; s.gears = 6; s.spread = 2.6; s.shiftTime = 0.07;
        s.block = {{1500, 3200, 6000}};
        s.grip = 0.90; s.squeal = 0.5; s.pedalTime = 0.11;
    });

    add("Rotax Kart 125", "125 cc single-speed kart, 14,800 rpm ring-ding", [](EngineSpec& s) {
        s.kind = Kind::TwoStroke;
        s.cyl = layout({0}, {0}, {0.14});
        s.litres = 0.125; s.boreStroke = 1.0; s.compression = 9.0; s.idle = 2500; s.redline = 14800; s.inertia = 0.006;
        s.breath = 1.6; s.evo = 90; s.ivo = 120; s.burnVar = 0.10; s.burnDur = 40; s.friction = 1.7;
        s.headerDia = 0.036;
        s.exhaust = {{0.16, 0.042, 14000, 0.99}, {0.14, 0.060, 14000, 0.99}, {0.18, 0.090, 14000, 0.99},
                     {0.08, 0.050, 14000, 0.99}, {0.16, 0.022, 14000, 0.98}, {0.18, 0.030, 7000, 0.96}};
        s.steep = 1.3; s.crackle = 0.3; s.runnerLen = 0.10; s.plenum = 0.4; s.ductLen = 0.2;
        s.inLevel = 0.40; s.mechLevel = 0.30;
        s.mass = 85; s.vmax = 130; s.gears = 1; s.shiftTime = 0.1;
        s.block = {{1700, 3600, 7000}};
        s.grip = 0.70; s.squeal = 0.8; s.pedalTime = 0.11;
    });

    add("BMW Boxer Twin", "1.17 L air-cooled flat twin, shaft drive", [](EngineSpec& s) {
        s.cyl = layout({0, 360}, {0, 1}, {0.45, 0.50});
        s.litres = 1.17; s.boreStroke = 1.38; s.compression = 12; s.idle = 1100; s.redline = 7500; s.inertia = 0.09;
        s.breath = 1.1; s.evo = 120; s.evc = 384; s.ivo = 338; s.ivc = 602; s.burnVar = 0.05;
        s.headerDia = 0.045;
        s.exhaust = {{0.70, 0.055, 9000, 0.97}, {0.30, 0.110, 4000, 0.94}, {0.35, 0.050, 9000, 0.97}};
        s.steep = 1.2; s.crackle = 0.45;
        s.inLevel = 0.50; s.mechLevel = 0.30;
        s.mass = 222; s.vmax = 200; s.gears = 6; s.spread = 3.2; s.shiftTime = 0.15;
        s.block = {{900, 2000, 4000}};
        s.grip = 0.95; s.squeal = 0.7; s.pedalTime = 0.14;
    });

    add("Honda CB750 Four", "750 cc air-cooled four, 1969 superbike", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0}, {0.55, 0.58, 0.58, 0.55});
        s.litres = 0.75; s.boreStroke = 0.97; s.compression = 9.0; s.idle = 1000; s.redline = 8500; s.inertia = 0.035;
        s.breath = 1.05; s.evo = 124; s.evc = 378; s.ivo = 344; s.ivc = 596; s.burnVar = 0.06; s.friction = 1.3;
        s.headerDia = 0.034;
        s.exhaust = {{0.75, 0.045, 11000, 0.98}, {0.30, 0.070, 6000, 0.96}, {0.08, 0.045, 11000, 0.99}};
        s.steep = 1.2; s.crackle = 0.3; s.runnerLen = 0.14; s.plenum = 1.2; s.ductLen = 0.25;
        s.inLevel = 0.50; s.mechLevel = 0.25;
        s.mass = 249; s.vmax = 180; s.gears = 5; s.spread = 3.0; s.shiftTime = 0.15;
        s.block = {{1100, 2400, 4500}};
        s.grip = 0.85; s.squeal = 0.6; s.pedalTime = 0.13;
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
        s.inLevel = 0.40; s.mechLevel = 0.20;
        s.mass = 1995; s.vmax = 420; s.gears = 7; s.shiftTime = 0.08; s.cdA = 0.75;
        s.grip = 1.30; s.drive = Drive::All; s.launchCtl = true; s.launchAt = 0.35; s.limitStyle = Limit::Fuel;
    });

    add("GR Yaris Turbo", "1.6 L rally three, anti-lag pops on lift-off", [](EngineSpec& s) {
        s.cyl = layout(even(3), {0}, {0.34, 0.38, 0.36});
        s.litres = 1.6; s.boreStroke = 0.97; s.compression = 10.5; s.idle = 850; s.redline = 6500; s.inertia = 0.09;
        s.breath = 1.08; s.evo = 124; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.05;
        s.headerDia = 0.040;
        s.exhaust = {{0.15, 0.050, 3400, 0.84}, {1.5, 0.065, 8000, 0.97}, {0.40, 0.130, 3000, 0.94}, {0.45, 0.065, 8000, 0.97}};
        s.steep = 1.15; s.crackle = 1.0; s.exNoise = 1.25; s.antilag = 0.85;
        s.blown = Blown::Turbo; s.boostBar = 1.7; s.spool = 1.0; s.bov = Valve::BlowOff; s.whistle = 1.4;
        s.inLevel = 0.50; s.mass = 1280; s.vmax = 230; s.gears = 6;
        s.grip = 1.20; s.drive = Drive::All; s.launchCtl = true; s.launchAt = 0.40; s.limitStyle = Limit::Fuel;
    });


    add("GT500 Predator SC", "5.2 L supercharged, cross-plane roar, seven-speed DCT", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.64, 0.78, 0.70, 0.84, 0.74, 0.67, 0.81, 0.73});
        s.litres = 5.2; s.boreStroke = 1.01; s.compression = 9.5; s.idle = 800; s.redline = 7500; s.inertia = 0.34;
        s.breath = 1.12; s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.04; s.vvt = 20;
        s.headerDia = 0.049;
        s.exhaust = {{1.1, 0.060, 9000, 0.97}, {0.45, 0.085, 3200, 0.95}, {0.9, 0.070, 2400, 0.94}, {0.45, 0.064, 8000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.3; s.steep = 1.0; s.crackle = 0.55;
        s.blown = Blown::Roots; s.boostBar = 0.83; s.whistle = 0.55;
        s.inLevel = 0.50; s.mass = 1905; s.vmax = 290; s.gears = 7; s.shiftTime = 0.08; s.pedalTime = 0.18;
        s.grip = 1.05; s.launchCtl = true; s.launchAt = 0.38; s.limitStyle = Limit::Fuel;
    });

    add("GT500 Trinity SC", "5.8 L supercharged, the 662 hp hammer, six-speed manual", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.66, 0.80, 0.72, 0.86, 0.76, 0.69, 0.83, 0.75});
        s.litres = 5.8; s.boreStroke = 0.91; s.compression = 9.0; s.idle = 750; s.redline = 6500; s.inertia = 0.38;
        s.breath = 1.1; s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.045;
        s.headerDia = 0.050;
        s.exhaust = {{1.15, 0.060, 9000, 0.97}, {0.40, 0.085, 3200, 0.95}, {0.8, 0.070, 2400, 0.94}, {0.4, 0.064, 8000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.3; s.steep = 1.0; s.crackle = 0.5;
        s.blown = Blown::Roots; s.boostBar = 0.97; s.whistle = 0.85;
        s.inLevel = 0.48; s.mass = 1760; s.vmax = 322; s.gears = 6; s.shiftTime = 0.30; s.pedalTime = 0.19;
        s.grip = 1.0; s.limitStyle = Limit::Fuel;
    });

    add("Terminator Cobra SC", "4.6 L supercharged, Eaton whine over a deep burble", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.58, 0.70, 0.62, 0.76, 0.66, 0.60, 0.73, 0.65});
        s.litres = 4.6; s.boreStroke = 1.0; s.compression = 8.5; s.idle = 750; s.redline = 6500; s.inertia = 0.30;
        s.breath = 1.08; s.evo = 122; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.045;
        s.headerDia = 0.046;
        s.exhaust = {{1.0, 0.056, 9000, 0.97}, {0.40, 0.080, 3200, 0.95}, {0.7, 0.066, 2400, 0.94}, {0.4, 0.060, 8000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.3; s.steep = 1.0; s.crackle = 0.45;
        s.blown = Blown::Roots; s.boostBar = 0.55; s.whistle = 1.25;
        s.inLevel = 0.45; s.mass = 1660; s.vmax = 278; s.gears = 6; s.shiftTime = 0.28; s.pedalTime = 0.18;
        s.grip = 0.95; s.limitStyle = Limit::Fuel;
    });

    add("Corvette Z06 LT4", "6.2 L supercharged pushrod, NPP bark and lift-off pops", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.70, 0.84, 0.74, 0.92, 0.78, 0.72, 0.88, 0.82});
        s.litres = 6.2; s.boreStroke = 1.12; s.compression = 10.0; s.idle = 725; s.redline = 6600; s.inertia = 0.33;
        s.breath = 1.12; s.evo = 120; s.evc = 382; s.ivo = 340; s.ivc = 598; s.burnVar = 0.04;
        s.headerDia = 0.052;
        s.exhaust = {{1.2, 0.062, 9000, 0.97}, {0.35, 0.110, 3600, 0.95}, {0.85, 0.068, 2300, 0.94}, {0.4, 0.060, 8500, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.35; s.steep = 1.05; s.crackle = 0.85;
        s.blown = Blown::Roots; s.boostBar = 0.65; s.whistle = 0.9;
        s.inLevel = 0.48; s.mass = 1598; s.vmax = 297; s.gears = 7; s.shiftTime = 0.20; s.pedalTime = 0.17;
        s.grip = 1.15; s.launchCtl = true; s.launchAt = 0.35; s.limitStyle = Limit::Fuel;
    });

    add("Corvette C8 Z06", "5.5 L flat-plane, 8,600 rpm howl from corner mufflers", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1}, {0.60, 0.62, 0.61, 0.63, 0.60, 0.62, 0.61, 0.63});
        s.litres = 5.5; s.boreStroke = 1.30; s.compression = 12.5; s.idle = 1050; s.redline = 8600; s.inertia = 0.20;
        s.breath = 1.22; s.evo = 124; s.evc = 380; s.ivo = 344; s.ivc = 600; s.burnVar = 0.04; s.vvt = 28;
        s.headerDia = 0.044;
        s.exhaust = {{0.62, 0.058, 11000, 0.98}, {0.30, 0.100, 4200, 0.96}, {0.8, 0.066, 2100, 0.94}, {0.35, 0.060, 9000, 0.98}};
        s.crossAfter = 1; s.crossMix = 0.15; s.steep = 1.25; s.crackle = 0.5;
        s.inLevel = 0.55; s.mass = 1566; s.vmax = 304; s.gears = 8; s.shiftTime = 0.08; s.pedalTime = 0.16;
        s.grip = 1.30; s.launchCtl = true; s.launchAt = 0.42; s.limitStyle = Limit::Fuel;
    });

    add("BMW M4 S58", "3.0 L turbo six, unequal pipes, rasp and bangs", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0}, {0.30, 0.46, 0.38, 0.52, 0.35, 0.49});
        s.litres = 3.0; s.boreStroke = 0.93; s.compression = 9.3; s.idle = 800; s.redline = 7200; s.inertia = 0.20;
        s.breath = 1.08; s.evo = 124; s.evc = 380; s.ivo = 342; s.ivc = 596; s.burnVar = 0.045; s.vvt = 30;
        s.headerDia = 0.044;
        s.exhaust = {{0.14, 0.050, 3200, 0.82}, {1.6, 0.076, 7500, 0.97}, {0.5, 0.150, 2600, 0.94}, {0.55, 0.076, 7500, 0.97}};
        s.steep = 1.1; s.crackle = 1.0; s.exNoise = 1.2;
        s.blown = Blown::Turbo; s.boostBar = 1.35; s.spool = 0.75; s.whistle = 1.15;
        s.converter = true;
        s.inLevel = 0.42; s.mass = 1775; s.vmax = 290; s.gears = 8; s.spread = 5.2; s.shiftTime = 0.22; s.pedalTime = 0.16;
        s.grip = 1.15; s.drive = Drive::All; s.limitStyle = Limit::Soft;
    });


    add("GT-R VR38", "3.8 L twin-turbo V6, titanium exhaust, all-wheel launch", [](EngineSpec& s) {
        s.cyl = layout(even(6), {0, 1}, {0.44, 0.48, 0.46, 0.50, 0.45, 0.49});
        s.litres = 3.8; s.boreStroke = 1.08; s.compression = 9.0; s.idle = 750; s.redline = 7100; s.inertia = 0.19;
        s.breath = 1.05; s.evo = 124; s.evc = 380; s.ivo = 342; s.ivc = 598; s.burnVar = 0.04; s.vvt = 20;
        s.headerDia = 0.044;
        s.exhaust = {{0.15, 0.052, 3200, 0.82}, {1.7, 0.076, 7500, 0.97}, {0.45, 0.145, 2700, 0.94}, {0.5, 0.076, 7500, 0.97}};
        s.crossAfter = 1; s.crossMix = 0.35; s.steep = 1.05; s.crackle = 0.6;
        s.blown = Blown::Turbo; s.boostBar = 1.0; s.spool = 0.85; s.bov = Valve::BlowOff; s.whistle = 1.1;
        s.inLevel = 0.42; s.mass = 1765; s.vmax = 315; s.gears = 6; s.shiftTime = 0.10; s.pedalTime = 0.16;
        s.grip = 1.20; s.drive = Drive::All; s.launchCtl = true; s.launchAt = 0.38; s.limitStyle = Limit::Fuel;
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
        s.inLevel = 0.55; s.mass = 1855; s.vmax = 305; s.gears = 7; s.shiftTime = 0.12; s.pedalTime = 0.16;
        s.grip = 1.0; s.limitStyle = Limit::Fuel;
    });

    add("SLS AMG M159", "6.2 L NA V8, the last hand-built AMG hammer", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.66, 0.80, 0.70, 0.88, 0.74, 0.68, 0.84, 0.78});
        s.litres = 6.2; s.boreStroke = 1.08; s.compression = 11.3; s.idle = 700; s.redline = 7200; s.inertia = 0.30;
        s.breath = 1.15; s.evo = 120; s.evc = 382; s.ivo = 340; s.ivc = 600; s.burnVar = 0.04;
        s.headerDia = 0.050;
        s.exhaust = {{1.35, 0.062, 9000, 0.97}, {0.35, 0.120, 3800, 0.95}, {0.5, 0.060, 9000, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.45; s.steep = 1.1; s.crackle = 0.55;
        s.inLevel = 0.50; s.mass = 1620; s.vmax = 317; s.gears = 7; s.shiftTime = 0.09; s.pedalTime = 0.17;
        s.grip = 1.05; s.launchCtl = true; s.launchAt = 0.40; s.limitStyle = Limit::Fuel;
    });

    add("426 Hemi V8", "7.0 L big-cam hemi, solid lifters, cross-ram lope", [](EngineSpec& s) {
        s.cyl = layout(even(8), {0, 1, 1, 0, 1, 0, 0, 1}, {0.72, 0.86, 0.78, 0.92, 0.82, 0.75, 0.89, 0.81});
        s.litres = 7.0; s.boreStroke = 1.13; s.compression = 10.5; s.idle = 750; s.redline = 6000; s.inertia = 0.42;
        s.breath = 1.05; s.evo = 112; s.evc = 396; s.ivo = 324; s.ivc = 612; s.burnVar = 0.10;
        s.headerDia = 0.054;
        s.exhaust = {{1.5, 0.064, 8500, 0.97}, {0.45, 0.145, 3000, 0.93}, {0.5, 0.060, 8500, 0.97}};
        s.crossAfter = 0; s.crossMix = 0.35; s.steep = 1.0; s.crackle = 0.3;
        s.inLevel = 0.45; s.mechLevel = 0.30; s.mass = 1740; s.vmax = 225; s.gears = 4; s.shiftTime = 0.35; s.pedalTime = 0.22;
        s.grip = 0.85;
    });

    add("Panigale V4", "1.1 L counter-rotating V4, 14,000 rpm wail", [](EngineSpec& s) {
        s.cyl = layout(even(4), {0, 1}, {0.40, 0.44, 0.42, 0.46});
        s.litres = 1.1; s.boreStroke = 1.51; s.compression = 14.0; s.idle = 1500; s.redline = 14000; s.inertia = 0.026;
        s.breath = 1.30; s.evo = 116; s.evc = 392; s.ivo = 330; s.ivc = 612; s.friction = 1.5;
        s.headerDia = 0.038;
        s.exhaust = {{0.45, 0.048, 14000, 0.99}, {0.20, 0.070, 7000, 0.96}, {0.06, 0.050, 14000, 0.99}};
        s.steep = 1.3; s.crackle = 0.8; s.runnerLen = 0.12; s.plenum = 2.0; s.ductLen = 0.25;
        s.inLevel = 0.55; s.mass = 198; s.vmax = 299; s.gears = 6; s.spread = 2.7; s.shiftTime = 0.055;
        s.block = {{1500, 3100, 5600}};
        s.grip = 1.10; s.squeal = 0.7; s.pedalTime = 0.13; s.limitStyle = Limit::Fuel;
    });

    add("McLaren F1 V12", "6.1 L, no catalysts, the 240 mph original", [](EngineSpec& s) {
        s.cyl = layout(even(12), {0, 1}, {0.54, 0.56, 0.55, 0.57, 0.54, 0.56, 0.55, 0.57, 0.54, 0.56, 0.55, 0.57});
        s.litres = 6.1; s.boreStroke = 0.99; s.compression = 11.0; s.idle = 1000; s.redline = 7500; s.inertia = 0.17;
        s.breath = 1.18; s.evo = 124; s.evc = 382; s.ivo = 344; s.ivc = 600; s.burnVar = 0.04;
        s.headerDia = 0.044;
        s.exhaust = {{0.70, 0.062, 11000, 0.98}, {0.30, 0.120, 4500, 0.95}, {0.45, 0.058, 11000, 0.98}};
        s.crossAfter = 0; s.crossMix = 0.25; s.steep = 1.15; s.crackle = 0.5;
        s.inLevel = 0.50; s.mass = 1140; s.vmax = 386; s.gears = 6; s.shiftTime = 0.30; s.pedalTime = 0.17;
        s.grip = 1.0; s.limitStyle = Limit::Fuel;
    });

    return list;
}

// =============================================================================
//  6. MICROPHONES, SPACE AND MASTERING
// =============================================================================

enum class Mic { Outside = 0, EngineBay = 1, Cabin = 2 };
static const char* micName(int m) { return m == 0 ? "Outside" : (m == 1 ? "Engine bay" : "Cabin"); }

class Studio {
public:
    std::atomic<int> mic{0};
    std::atomic<double> volume{0.8};

    Studio() {
        const double len[4] = {0.0297, 0.0371, 0.0411, 0.0437};
        for (int i = 0; i < 4; ++i) { fdn[i].init(len[i] * RATE); fl[i] = len[i] * RATE; fdLp[i].set(2600, RATE); }
        ground[0].init(400); ground[1].init(400); centreDelay.init(64);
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

    void render(Engine& e, float* out, int frames, double fade0 = 1, double fade1 = 1) {
        const int m = mic.load();
        const double vol = volume.load();
        for (int n = 0; n < frames; ++n) {
            for (int k = 0; k < 2; ++k) {
                double a, b, c, d; e.step(a, b, c, d);
                hist[0][pos] = a; hist[1][pos] = b; hist[2][pos] = c; hist[3][pos] = d; hist[4][pos] = e.road;
                pos = (pos + 1) % TAPS;
            }
            double s[5] = {0, 0, 0, 0, 0};
            for (int i = 0; i < TAPS; ++i) {
                int j = pos + i; if (j >= TAPS) j -= TAPS;
                for (int q = 0; q < 5; ++q) s[q] += fir[i] * hist[q][j];
            }
            double L, R, wet, centre;
            if (m == 0)      { centre = 0.55 * inLpO.run(s[2]) + 0.8 * meLpO.run(s[3]) + 0.6 * s[4]; L = 0.72 * exLpO[0].run(s[0]) + 0.30 * s[0] + centre; R = s[1] + centre; wet = 0.07; }
            else if (m == 1) { centre = 1.5 * s[2] + 2.6 * s[3] + 0.3 * s[4]; L = 0.45 * exLp[0].run(s[0]) + centre; R = centre; wet = 0.10; }
            else {
                centre = 1.2 * inLp.run(s[2]) + 1.2 * meLp.run(s[3]) + 0.10 * s[2] + 0.8 * s[4];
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
            double f[4], sum = 0;
            for (int i = 0; i < 4; ++i) { f[i] = fdLp[i].lp(fdn[i].read(fl[i])) * 0.80; sum += f[i]; }
            for (int i = 0; i < 4; ++i) fdn[i].write((i & 1 ? R : L) * 0.5 + f[i] - 0.5 * sum);
            L += wet * (f[0] + f[2] - f[3]) * 1.4; R += wet * (f[1] + f[3] - f[2]) * 1.4;
            if (m != 2) { L = shelf[0].run(L); R = shelf[1].run(R); }   // chest weight (the cabin already booms)
            L = dcOut[0].hp(L); R = dcOut[1].hp(R);

            // A recorder's level control: idle stays audible, full throttle does not clip.
            const double pk = 0.5 * (L * L + R * R);
            env += (pk > env ? 0.0009 : 0.00010) * (pk - env);
            const double lvl = std::sqrt(env) + 1e-4;
            const double g = std::pow(lvl / 0.9, -0.55) * 0.24;
            const double gTo = std::min(g, 1.6);
            gain += (gTo < gain ? 0.004 : 0.0007) * (gTo - gain);
            const double fade = fade0 + (fade1 - fade0) * n / frames;
            L *= gain * vol * fade * 1.15; R *= gain * vol * fade * 1.15;
            // Look-ahead limiter: samples wait 2 ms in a ring, so the gain can be pulled down
            // before a peak arrives instead of flattening it after the fact.
            limHist[0][limPos] = L; limHist[1][limPos] = R;
            double pk2 = 0;
            for (int q = 0; q < LIMN; ++q) {
                pk2 = std::max(pk2, std::fabs(limHist[0][q]));
                pk2 = std::max(pk2, std::fabs(limHist[1][q]));
            }
            const double wantG = pk2 > 0.82 ? 0.82 / pk2 : 1.0;
            limGain += (wantG < limGain ? 0.30 : 0.0006) * (wantG - limGain);
            const int di = (limPos - LIMN + 1 + LIMN) % LIMN;
            const double oL = limHist[0][di] * limGain, oR = limHist[1][di] * limGain;
            limPos = (limPos + 1) % LIMN;
            out[2 * n]     = static_cast<float>(limit(oL));
            out[2 * n + 1] = static_cast<float>(limit(oR));
        }
    }

private:
    static constexpr int TAPS = 95;
    double fir[TAPS]{}, hist[5][TAPS]{};
    int pos = 0;
    Delay fdn[4], ground[2];
    double fl[4]{};
    OnePole fdLp[4], dcOut[2];
    Biquad boom[2], wall[2], exLp[2], exLpO[2], shelf[2], inLp, meLp, inLpO, meLpO;
    double env = 0.0, gain = 0.3;
    static double limit(double x) {                                           // safety only: clean to 0.88, then rounds off
        const double a = std::fabs(x);
        if (a <= 0.88) return x;
        const double y = 0.88 + 0.11 * std::tanh((a - 0.88) / 0.11);
        return x < 0 ? -y : y;
    }
    double delayedCentre(double x) { centreDelay.write(x); return centreDelay.read(11); }
    static constexpr int LIMN = 128;
    double limHist[2][LIMN]{};
    int limPos = 0;
    double limGain = 1;
    Delay centreDelay;
};

// =============================================================================
//  7. AUTO-DRIVER: works the pedals for the demo mode and for WAV rendering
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

// Fills from the middle: right (cyan) when speeding up, left (orange) when braking. Full scale 1.6 g.
// The white ticks are the peak readings held since they happened, decaying slowly.
static std::string gMeter(double g, int width, double peakPos, double peakNeg) {
    const int mid = width / 2, n = static_cast<int>(std::lround(clampd(g / 1.6, -1, 1) * mid));
    const int pPos = mid + static_cast<int>(std::lround(clampd(peakPos / 1.6, 0, 1) * mid));
    const int pNeg = mid - static_cast<int>(std::lround(clampd(peakNeg / 1.6, 0, 1) * mid));
    std::string s;
    for (int i = 0; i < width; ++i) {
        const bool filled = (i >= mid && i < mid + n) || (i < mid && i >= mid + n);
        if (!filled && ((i == pPos && peakPos > 0.02) || (i == pNeg && peakNeg > 0.02))) {
            s += "\x1b[48;5;238m\x1b[38;5;255m|\x1b[0m";
            continue;
        }
        s += i >= mid && i < mid + n ? "\x1b[48;5;51m" : (i < mid && i >= mid + n ? "\x1b[48;5;214m" : "\x1b[48;5;236m");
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

// Plain-language family of an engine, for the dashboard heading and --list.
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
    int cmdShift = 0; bool cmdIgnition = false, cmdAuto = false;
    Telemetry shown; std::vector<float> recorded; bool recording = false;
    std::atomic<double> thrCmd{0}, brakeCmd{0}, clutchCmd{0}, cpu{0};
    std::atomic<bool> autoOn{false}, autoGear{false}, traction{true}, tooFast{false};

    constexpr int ENGINES_PER_PAGE = 24;             // 8 rows x 3 columns; the rest of the screen is instruments
    const int pageCount = static_cast<int>((specs.size() + ENGINES_PER_PAGE - 1) / ENGINES_PER_PAGE);
    double peakGPos = 0, peakGNeg = 0;
    int current = std::max(0, std::min(startEngine, static_cast<int>(specs.size()) - 1));
    auto running = std::make_unique<Engine>(specs[current]);
    running->start();
    AutoDriver driver;
    double level = 0;

    // ---- race mode: a standing-start quarter mile against an AI car --------------------
    // The audio thread owns both engines and the race clock; the screen thread sends
    // commands (under mx) and reads the atomic race state for the dashboard.
    Studio aiStudio;
    std::unique_ptr<Engine> aiRunning;
    std::vector<float> aiBuf;
    Delay aiDelayL, aiDelayR;
    OnePole aiAirL, aiAirR;
    std::atomic<int> racePhase{0};                       // 0 none, 1 staging, 2 running, 3 finished
    std::atomic<double> raceElapsed{0}, raceClock{0}, raceDistP{0}, raceDistA{0}, playerET{0}, aiET{0};
    std::atomic<bool> raceFalse{false};
    int aiCmd = -1; bool cmdRaceStart = false, cmdRaceAbort = false;   // under mx
    int aiIdx = -1;                                      // screen thread only (dashboard line)
    int aiSpecIdx = -1;                                  // audio thread's copy, set under mx
    double aiReact = 0.3; int lastLight = -1;            // audio thread only
    double beepT = 0, beepF = 0, beepPhase = 0;          // audio thread only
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
            if (cmdAuto) { cmdAuto = false; driver.reset(); if (!autoOn) running->neutral(); }
            if (cmdRaceStart && !next) {
                cmdRaceStart = false; aiSpecIdx = aiCmd;
                running = std::make_unique<Engine>(specs[current]); running->start();
                if (specs[current].gears > 1 && running->telemetry().gear == 0) running->userShift(+1);
                aiRunning = std::make_unique<Engine>(specs[aiSpecIdx]); aiRunning->start();
                if (specs[aiSpecIdx].gears > 1 && aiRunning->telemetry().gear == 0) aiRunning->userShift(+1);
                aiRunning->setAutomatic(false); aiRunning->setTraction(true);
                aiDelayL.init(30000); aiDelayR.init(30000);
                raceDistP = 0; raceDistA = 0; raceClock = 0; raceElapsed = 0; playerET = 0; aiET = 0; raceFalse = false;
                aiReact = 0.18 + 0.35 * raceRng.uni(); lastLight = -1; beepT = 0;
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
        if (aiRunning) {
            const double rdt = frames / static_cast<double>(RATE);
            const Telemetry tp = running->telemetry(), ta = aiRunning->telemetry();
            if (racePhase == 1) {
                raceElapsed.store(raceElapsed.load() + rdt);
                const double te = raceElapsed;
                if ((te >= 0.6 && lastLight < 1) || (te >= 1.4 && lastLight < 2) || (te >= 2.2 && lastLight < 3)) { ++lastLight; beepF = 440; beepT = 0.15; }
                if (te >= 3.0) { racePhase = 2; raceClock = 0; beepF = 880; beepT = 0.4; }
                running->setBrake(1);                                        // transbrake: held until GO, so idle creep can't false-start you
                aiRunning->setClutch(0); aiRunning->setBrake(1); aiRunning->setThrottle(0.72);
                if (tp.kmh > 2.0) { raceFalse = true; racePhase = 3; aiRunning->setThrottle(0); }
            } else if (racePhase == 2) {
                raceClock.store(raceClock.load() + rdt);
                if (raceClock.load() >= aiReact) {
                    aiRunning->setBrake(0); aiRunning->setThrottle(1);
                    const EngineSpec& as = specs[aiSpecIdx];
                    if (!ta.shifting && ta.gear > 0 && ta.gear < as.gears && ta.rpm > as.redline * 0.97) aiRunning->shift(+1);
                }
                raceDistP.store(raceDistP.load() + tp.kmh / 3.6 * rdt);
                raceDistA.store(raceDistA.load() + ta.kmh / 3.6 * rdt);
                if (playerET == 0 && raceDistP.load() >= 402) playerET = raceClock.load();
                if (aiET == 0 && raceDistA.load() >= 402) aiET = raceClock.load();
                if ((playerET.load() > 0 && aiET.load() > 0) || raceClock.load() > 90) { racePhase = 3; aiRunning->setThrottle(0.25); }
            } else if (racePhase == 3 && !raceFalse) {
                aiRunning->setThrottle(playerET.load() > 0 ? 0.2 : 0.5);    // coast home once both are done
                raceDistA.store(raceDistA.load() + ta.kmh / 3.6 * rdt);
                if (aiET == 0 && raceDistA.load() >= 402) aiET = raceClock.load();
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
        if (aiRunning) {                                        // the rival, where the gap puts it
            if (static_cast<int>(aiBuf.size()) < frames * 2) aiBuf.resize(frames * 2);
            aiStudio.render(*aiRunning, aiBuf.data(), frames);
            const double gap = raceDistA.load() - raceDistP.load(), dist = std::sqrt(gap * gap + 16.0);
            const double delay = std::min(dist / 343.0 * RATE, 28000.0);
            double g = std::min(0.9, 6.0 / dist);
            if (dist > 150) g *= clampd((190.0 - dist) / 40.0, 0, 1);
            const double fc = clampd(9000.0 * std::pow(6.0 / dist, 0.7), 300, 9000);
            aiAirL.set(fc, RATE); aiAirR.set(fc, RATE);
            const double gl = gap >= 0 ? g : g * 0.62, gr = gap >= 0 ? g * 0.62 : g;   // ahead of you: louder on the left
            for (int n = 0; n < frames; ++n) {
                aiDelayL.write(aiBuf[2 * n]); aiDelayR.write(aiBuf[2 * n + 1]);
                out[2 * n]     = static_cast<float>(softClip(out[2 * n] + aiAirL.lp(aiDelayL.read(delay)) * gl));
                out[2 * n + 1] = static_cast<float>(softClip(out[2 * n + 1] + aiAirR.lp(aiDelayR.read(delay)) * gr));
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
                    auto powerProxy = [](const EngineSpec& e) { return e.litres * e.redline * (e.blown != Blown::None ? 1.7 : 1.0); };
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
                    { std::lock_guard<std::mutex> l(mx); aiCmd = idx; cmdRaceStart = true; }
                    say("Race: floor the gas to build boost \xe2\x80\x94 the transbrake launches you at GO");
                }
            }
            else if (k == 27) { if (racePhase.load() > 0) { std::lock_guard<std::mutex> l(mx); cmdRaceAbort = true; say("Race abandoned"); } }
            else if (k == 'g') { autoGear = !autoGear; say(autoGear ? "Automatic gearbox: just use the gas and brake" : "Manual gearbox: X shifts up, Z shifts down"); }
            else if (k == 't') { traction = !traction; say(traction ? "Traction control on" : "Traction control off: expect wheelspin"); }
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
            current = want; latched = 0;
            auto e = std::make_unique<Engine>(specs[current]); e->start();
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
        termSize(termCols, termRows);
        const int barW = std::max(24, std::min(termCols - 26, 96));
        const double scale = s.redline * 1.08;
        peakGPos = std::max({0.0, t.g, peakGPos - dt * 4 * 0.12});
        peakGNeg = std::max({0.0, -t.g, peakGNeg - dt * 4 * 0.12});
        std::string o = "\x1b[H"; char line[320];
        auto put = [&](const std::string& x) { o += x + "\x1b[K\r\n"; };
        const int page = current / ENGINES_PER_PAGE;
        std::snprintf(line, sizeof line, "engine %d/%zu · page %d/%d", current + 1, specs.size(), page + 1, pageCount);
        put("\x1b[1m  FIRING ORDER\x1b[0m\x1b[38;5;245m   simulated live, no samples   " + std::string(line) + "\x1b[0m");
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
        put("  \x1b[38;5;245m[" + engineGroup(s) + "]  " + s.blurb + "\x1b[0m");
        const bool shiftNow = t.gear > 0 && t.gear < s.gears && t.rpm > s.redline * 0.93;
        std::snprintf(line, sizeof line, "  \x1b[1m%6.0f\x1b[0m rpm  ", t.rpm);
        put(line + bar(t.rpm / scale, barW, 1 / 1.08 - 0.03) +
            (t.limiter ? " \x1b[1;38;5;196mLIMIT\x1b[0m" : shiftNow ? " \x1b[1;38;5;78m\u25B2 SHIFT\x1b[0m" : ""));
        std::snprintf(line, sizeof line, "  %+6.2f g    ", std::fabs(t.g) < 0.005 ? 0.0 : t.g);
        put(line + gMeter(t.g, barW, peakGPos, peakGNeg));
        {
            std::string camInfo;
            if (t.vtec) camInfo = "\x1b[38;5;51mVTEC high cam\x1b[0m";
            else if (t.camDeg > 2) { std::snprintf(line, sizeof line, "\x1b[38;5;51mcam +%0.0f\xc2\xb0\x1b[0m", t.camDeg); camInfo = line; }
            else if (t.deact) camInfo = "\x1b[38;5;245mcylinders deactivated\x1b[0m";
            if (s.blown != Blown::None) {
                std::snprintf(line, sizeof line, "  boost   %+5.2f bar ", t.boost);
                put(line + bar(t.boost / std::max(s.boostBar, 0.01), 30, 0.95) + (camInfo.empty() ? "" : "  " + camInfo));
            } else {
                std::snprintf(line, sizeof line, "  intake  %5.2f bar ", t.map * 1.013);
                put(line + bar(t.map * 1.013 / 1.3, 30, 2) + (camInfo.empty() ? "" : "  " + camInfo));
            }
        }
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
                std::snprintf(rb, sizeof rb, "RACE vs %s \xc2\xb7 %+0.0f m \xc2\xb7 %.2f s", specs[aiIdx].name.c_str(), gap, raceClock.load());
                doing = std::string(gap > 0 ? "\x1b[1;38;5;196m" : "\x1b[1;38;5;78m") + rb + "\x1b[0m";
            } else if (rp == 3) {
                if (raceFalse.load()) doing = "\x1b[1;38;5;196mFALSE START\x1b[0m  F to race again";
                else {
                    char rb[160];
                    const double pe = playerET.load(), ae = aiET.load();
                    const bool won = pe > 0 && (ae == 0 || pe < ae);
                    std::snprintf(rb, sizeof rb, "%s \xe2\x80\x94 you %.2f s \xc2\xb7 rival %.2f s \xc2\xb7 F again", won ? "YOU WIN" : "RIVAL WINS", pe, ae);
                    doing = std::string(won ? "\x1b[1;38;5;78m" : "\x1b[1;38;5;196m") + rb + "\x1b[0m";
                }
            }
        }
        std::snprintf(line, sizeof line, "  %s  %s  %s", t.running ? "\x1b[38;5;78mengine running\x1b[0m" : "\x1b[38;5;214mengine off (E to start)\x1b[0m",
                      isRec ? "\x1b[38;5;196m\u25CF recording\x1b[0m " : "", doing.c_str());
        put(line);
        put("");
        put("  \x1b[1mW\x1b[0m/\u2191 gas  \x1b[1mS\x1b[0m/\u2193 brake  \x1b[1mV\x1b[0m clutch  \x1b[1mSpace\x1b[0m blip  \x1b[1m0-9\x1b[0m hold throttle  \x1b[1mX\x1b[0m/\x1b[1mZ\x1b[0m gear up/down");
        put("  \x1b[1mG\x1b[0m automatic gearbox  \x1b[1mT\x1b[0m traction control  \x1b[1mE\x1b[0m ignition  \x1b[1mA\x1b[0m auto-drive  \x1b[1mF\x1b[0m race");
        put("  \x1b[1m\u2190 \u2192\x1b[0m engine  \x1b[1m[\x1b[0m \x1b[1m]\x1b[0m page  \x1b[1mC\x1b[0m mic  \x1b[1mR\x1b[0m record  \x1b[1m+/-\x1b[0m volume  \x1b[1mQ\x1b[0m quit");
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
static int selfTest(const std::vector<EngineSpec>& specs, int only = -1) {
    int failed = 0;
    for (size_t ei = 0; ei < specs.size(); ++ei) {
        if (only >= 0 && static_cast<int>(ei) != only) continue;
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
        std::printf("%-4s %-22s idle %5.0f (target %5.0f)   top %6.0f (redline %6.0f)   loudness %.2f   fire %3.0f Hz\n",
                    ok ? "ok" : "FAIL", s.name.c_str(), idle, s.idle, top, s.redline, rms, fireHz);
    }
    std::printf("%s\n", failed ? "Some engines failed." : "All engines passed.");
    return failed ? 1 : 0;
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
    std::printf("%s\n  %s — %s\n", s.name.c_str(), engineGroup(s).c_str(), s.blurb.c_str());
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
    if (s.launchCtl) std::printf("  launch control at %.0f%% of the rev range\n", s.launchAt * 100);
    if (s.jake) std::printf("  compression-release engine brake\n");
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
        return selfTest(specs);
    }
    if (cmd == "--version") { std::puts("firing-order 1.3.0"); return 0; }
    return usage(cmd == "--help" || cmd == "-h" ? 0 : 1);
}
