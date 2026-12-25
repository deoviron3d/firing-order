#include <wasm_simd128.h>

struct LayerState { unsigned seed; float z, y, phase, env; };
static LayerState states[3];
static int ready;
static inline float minf(float a, float b) { return a < b ? a : b; }
static inline float maxf(float a, float b) { return a > b ? a : b; }
static inline float clampf(float a) { return minf(1, maxf(0, a)); }
static inline float noise(unsigned& s) { s ^= s << 13; s ^= s >> 17; s ^= s << 5; return static_cast<float>(s) / 2147483648.0f - 1.0f; }
static inline float sine(float x) { x -= static_cast<int>(x); if (x < 0) x += 1; x = x * 2 - 1; return x * (1.5708f - 0.6426f * x * x); }

extern "C" {
int fo_thread_ready() { return __atomic_fetch_add(&ready, 1, __ATOMIC_RELAXED); }
void fo_layer(float* out, int n, int kind, float speed, float load, float extra, unsigned seed) {
    if (kind < 0 || kind > 2 || n < 1) return;
    LayerState& s = states[kind]; if (!s.seed) s.seed = seed ? seed : 0x6d2b79f5u + kind * 1777u;
    const float sp = clampf(speed / 65.0f), l = clampf(load), e = clampf(extra);
    for (int i = 0; i < n; i += 4) {
        float q[4] = {0, 0, 0, 0};
        for (int j = 0; j < 4 && i + j < n; ++j) {
            const float nz = noise(s.seed);
            if (kind == 0) {
                s.z += (nz - s.z) * 0.17f; s.y += (nz - s.y) * 0.045f;
                const float scrub = clampf((l - 0.20f) * 1.5f); s.phase += (720 + e * 180) / 48000.0f; if (s.phase > 1) s.phase -= 1;
                q[j] = (s.z * 0.13f + (s.z - s.y) * 0.11f) * sp + (sine(s.phase) * 0.07f + nz * 0.045f) * scrub;
            } else if (kind == 1) {
                s.z += (nz - s.z) * 0.10f; s.y += (nz - s.y) * 0.025f;
                s.phase += (35 + sp * 80) / 48000.0f; if (s.phase > 1) s.phase -= 1;
                q[j] = (s.z - s.y) * (0.13f * sp * sp + 0.10f * l * (0.5f + sine(s.phase) * 0.5f));
            } else {
                const float rpm = extra * 9000.0f; s.phase += (35 + rpm * 0.018f) / 48000.0f; if (s.phase > 1) s.phase -= 1;
                const float center = (rpm - 2350) / 350, band = maxf(0, 1 - (center < 0 ? -center : center));
                s.z += (nz - s.z) * 0.18f; s.env += (band - s.env) * 0.001f;
                q[j] = (sine(s.phase) * 0.06f + s.z * 0.05f) * s.env * clampf(l * 1.5f);
            }
        }
        v128_t v = wasm_v128_load(q);
        v = wasm_f32x4_mul(v, wasm_f32x4_splat(kind == 2 ? 0.65f : 1.0f));
        if (i + 4 <= n) wasm_v128_store(out + i, v);
        else for (int j = 0; j < n - i; ++j) out[i + j] = q[j] * (kind == 2 ? 0.65f : 1.0f);
    }
}
}
