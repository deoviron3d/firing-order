#!/bin/sh
# Build web/firing-order-core.wasm from the engine core (engine-core.hpp +
# web/main.cpp) using wasi-sdk's clang++. wasi-sdk:
#   https://github.com/WebAssembly/wasi-sdk/releases
# Point WASI_SDK_PREFIX at its install folder if clang++ is not already the
# wasm one, e.g.  WASI_SDK_PREFIX=/opt/wasi-sdk ./web/build-wasm.sh
set -e
cd "$(dirname "$0")/.."

if [ -n "$WASI_SDK_PREFIX" ] && [ -x "$WASI_SDK_PREFIX/bin/clang++" ]; then
  CXX="$WASI_SDK_PREFIX/bin/clang++"
elif command -v clang++ >/dev/null 2>&1; then
  CXX="$(command -v clang++)"
else
  echo "No clang++ found. Install wasi-sdk from" >&2
  echo "  https://github.com/WebAssembly/wasi-sdk/releases" >&2
  echo "then run: WASI_SDK_PREFIX=/path/to/wasi-sdk ./web/build-wasm.sh" >&2
  exit 1
fi

EXPORTS="fo_count fo_name fo_redline fo_gearbox fo_gears fo_select fo_pedals fo_shift fo_ignite
fo_spec_info fo_spec_text fo_tune_set fo_ai_tune_set fo_tune_get fo_build_stock fo_build_tuned fo_build_text fo_ratio fo_final_ratio fo_curve_count fo_curve fo_set_auto fo_set_traction fo_set_crackle fo_set_valve fo_valve fo_valve_mode fo_race_start fo_race_stop fo_ai_pedals fo_ai_shift fo_race_gap fo_set_drag fo_ai_set_drag fo_beep fo_thump fo_whoosh fo_ai_rpm fo_ai_kmh fo_ai_redline fo_ai_gear fo_ai_gears fo_ai_get fo_raceable fo_set_volume fo_render fo_render_split fo_set_mic fo_throttle fo_pedal fo_boost fo_boost_max fo_bov fo_idle fo_crackle_tune fo_blown fo_cylinders fo_diesel fo_kind fo_propeller fo_flap fo_running fo_race_active fo_rpm fo_kmh fo_gear fo_build_count fo_build_name fo_build_base fo_build_category fo_build_tier fo_build_drive fo_build_mass fo_build_select fo_street_set fo_street_get fo_layer_budget fo_firing_phase fo_firing_events fo_cycle fo_cylinder_info fo_simd fo_pulse_wave fo_traffic_on fo_traffic_step fo_traffic_count fo_traffic_car fo_traffic_stats fo_traffic_status fo_traffic_steer fo_traffic_audio fo_traffic_score malloc free"
EXP=""
for s in $EXPORTS; do EXP="$EXP -Wl,--export=$s"; done

echo "Building web/firing-order-core.wasm with $CXX ..."
"$CXX" --target=wasm32-wasip1 -mexec-model=reactor -O2 -std=c++17 -fno-exceptions -Wall -Wextra \
  $EXP -Wl,--export-memory -Wl,--strip-all \
  web/main.cpp -o web/firing-order-core.wasm
"$CXX" --target=wasm32-wasip1 -mexec-model=reactor -O2 -std=c++17 -fno-exceptions -Wall -Wextra -msimd128 -mnontrapping-fptoint -mbulk-memory -fno-math-errno \
  $EXP -Wl,--export-memory -Wl,--strip-all \
  web/main.cpp -o web/firing-order-core-simd.wasm
if [ "${FO_NO_THREADS:-0}" != 1 ]; then
  "$CXX" --target=wasm32-wasip1 -O2 -std=c++17 -fno-exceptions -Wall -Wextra -msimd128 -matomics -mbulk-memory -nostdlib \
    -Wl,--no-entry -Wl,--import-memory -Wl,--shared-memory -Wl,--initial-memory=1048576 -Wl,--max-memory=1048576 -Wl,-z,stack-size=65536 \
    -Wl,--export=fo_layer -Wl,--export=fo_cylinder -Wl,--export=fo_thread_ready web/street-dsp.cpp -o web/street-dsp.wasm
fi
echo "Built web/firing-order-core.wasm. Smoke-test it with:"
echo "  node --experimental-wasi-unstable-preview1 web/smoke-test.mjs"
