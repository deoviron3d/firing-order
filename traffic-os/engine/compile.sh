#!/bin/sh
set -eu
cd "$(dirname "$0")"
# Use a WASI SDK C++ compiler. No WASI system calls are needed at runtime.
"${WASI_SDK_PATH:-/opt/wasi-sdk}/bin/clang++" -std=c++17 -O3 -Wall -Wextra \
  -fno-exceptions -fno-rtti -nostartfiles traffic.cpp -o ../src/traffic.wasm \
  -Wl,--strip-all -Wl,--no-entry -Wl,--export-memory \
  -Wl,--export=vehicles,--export=vehicleCount,--export=metres,--export=overtakes \
  -Wl,--export=playerLane,--export=reset,--export=setAutopilot,--export=steer,--export=advance