#include <wasm_simd128.h>

struct LayerState { unsigned seed; float z, y, phase, env, dronePhase; };
static LayerState states[3], cylinders[16];
static int ready;
static inline float minf(float a, float b) { return a < b ? a : b; }
static inline float maxf(float a, float b) { return a > b ? a : b; }
static inline float clampf(float a) { return minf(1, maxf(0, a)); }
static inline float noise(unsigned& s) { s ^= s << 13; s ^= s >> 17; s ^= s << 5; return static_cast<float>(s) / 2147483648.0f - 1.0f; }
static inline float sine(float x) { x -= static_cast<int>(x); if (x < 0) x += 1; x = x < 0.25f ? 4 * x : x < 0.75f ? 2 - 4 * x : 4 * x - 4; return x * (1.5708f - 0.5708f * x * x); }

extern "C" {
int fo_thread_ready() { return __atomic_fetch_add(&ready, 1, __ATOMIC_RELAXED); }
void fo_layer(float* out, int n, int kind, float speed, float load, float extra, unsigned seed, float low, float high, float drone) {
    if (kind < 0 || kind > 2 || n < 1) return;
    LayerState& s = states[kind]; if (!s.seed) s.seed = seed ? seed : 0x6d2b79f5u + kind * 1777u;
    const float sp = clampf(speed / 65.0f), l = clampf(load);
    const int surface = static_cast<int>(extra) & 7, corner = static_cast<int>(extra) & 8;
    for (int i = 0; i < n; i += 4) {
        float q[4] = {0, 0, 0, 0}, a[4] = {0, 0, 0, 0}, b[4] = {0, 0, 0, 0};
        for (int j = 0; j < 4 && i + j < n; ++j) {
            const float nz = noise(s.seed);
            if (kind == 0) {
                const float filter = surface == 1 ? 0.28f : surface == 2 ? 0.13f : surface == 3 ? 0.24f : surface == 4 ? 0.10f : 0.17f;
                const float base = surface == 1 ? 0.18f : surface == 2 ? 0.085f : surface == 3 ? 0.14f : surface == 4 ? 0.12f : 0.11f;
                s.z += (nz - s.z) * filter; s.y += (nz - s.y) * 0.045f;
                const float scrub = maxf(corner ? sp * (0.45f + 0.55f * l) : 0, clampf((l - 0.20f) * 1.5f));
                s.phase += (720 + sp * 180) / 48000.0f; if (s.phase > 1) s.phase -= 1;
                s.env += speed / 7.0f / 48000.0f; if (s.env > 1) s.env -= 1;
                a[j] = (s.z * base + (s.z - s.y) * 0.045f) * sp; b[j] = (sine(s.phase) * 0.055f + nz * 0.045f) * scrub * (surface == 4 ? 0.25f : 1);
                if (surface == 3) b[j] += sine(s.env) * 0.025f * sp;
                if (surface == 4) b[j] += (nz - s.z) * 0.075f * sp * sp;
            } else if (kind == 1) {
                s.z += (nz - s.z) * 0.10f; s.y += (nz - s.y) * 0.025f;
                a[j] = s.z; b[j] = s.y;
            } else {
                const float rpm = extra * 9000.0f; s.phase += (35 + rpm * 0.018f) / 48000.0f; if (s.phase > 1) s.phase -= 1;
                const float c1 = (rpm - (low > 0 ? low : 2350)) / 350, c2 = (rpm - (high > 0 ? high : 4100)) / 450;
                const float band = maxf(0, 1 - (c1 < 0 ? -c1 : c1)) + maxf(0, 1 - (c2 < 0 ? -c2 : c2)) * 0.45f;
                s.z += (nz - s.z) * 0.18f; s.env += (band - s.env) * 0.001f;
                s.dronePhase += rpm / 120.0f / 48000.0f; if (s.dronePhase > 1) s.dronePhase -= 1;
                const float tone = (sine(s.dronePhase) + 0.25f * sine(s.dronePhase * 2)) * clampf(drone) * 0.012f * (0.3f + 0.7f * s.env) * clampf(rpm / 750.0f);
                const float rattleLoad = load > 0 ? minf(2, load) : 1;
                a[j] = (sine(s.phase) * 0.045f + s.z * 0.035f) * rattleLoad * s.env + tone; b[j] = 1;
            }
        }
        v128_t av = wasm_v128_load(a), bv = wasm_v128_load(b), v;
        if (kind == 0) v = wasm_f32x4_add(av, bv);
        else if (kind == 1) v = wasm_f32x4_mul(wasm_f32x4_sub(av, bv), wasm_f32x4_splat(0.12f * sp * sp));
        else v = wasm_f32x4_mul(av, bv);
        if (i + 4 <= n) wasm_v128_store(out + i, v); else { wasm_v128_store(q, v); for (int j = 0; j < n - i; ++j) out[i + j] = q[j]; }
    }
}
void fo_cylinder(float* out, int n, int cylinder, unsigned seed) {
    if (cylinder < 0 || cylinder >= 16 || n < 1) return;
    LayerState& s = cylinders[cylinder]; if (!s.seed) s.seed = seed ? seed : 0x6d2b79f5u + cylinder * 1777u;
    for (int i = 0; i < n; i += 4) {
        float q[4] = {0, 0, 0, 0}, a[4] = {0, 0, 0, 0}, b[4] = {0, 0, 0, 0};
        for (int j = 0; j < 4 && i + j < n; ++j) { const float nz = noise(s.seed); s.z += (nz - s.z) * 0.22f; s.y += (nz - s.y) * 0.045f; a[j] = s.z - s.y; b[j] = nz; }
        v128_t v = wasm_f32x4_add(wasm_f32x4_mul(wasm_v128_load(a), wasm_f32x4_splat(1.8f)), wasm_f32x4_mul(wasm_v128_load(b), wasm_f32x4_splat(0.12f)));
        if (i + 4 <= n) wasm_v128_store(out + i, v); else { wasm_v128_store(q, v); for (int j = 0; j < n - i; ++j) out[i + j] = q[j]; }
    }
}
}
