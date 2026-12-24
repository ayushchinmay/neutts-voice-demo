#!/usr/bin/env bash
# Builds the WebAssembly engine into ../docs/engine.
#   EMSDK=/path/to/emsdk NEUTTS_SRC=/path/to/neutts engine/build.sh [build folder]
# NEUTTS_SRC: git clone --recurse-submodules https://github.com/neuphonic/neutts
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
: "${EMSDK:?set EMSDK to your emsdk folder}" "${NEUTTS_SRC:?set NEUTTS_SRC to a clone of neuphonic/neutts}"
build="${1:-$here/build}"
# ICU's packing tool runs in Node during the build, and needs a newer one than many systems have: use emsdk's own.
node="$(ls "$EMSDK"/node/*/bin/node "$EMSDK"/node/*/node.exe 2>/dev/null | head -1 || true)"
cmake -G Ninja -S "$here" -B "$build" -DCMAKE_BUILD_TYPE=Release -DNEUTTS_SRC="$NEUTTS_SRC" -DNEUTTS_WEB_LINK_OPT="${OPT:--O3}" \
    -DCMAKE_CROSSCOMPILING_EMULATOR="$node" \
    -DEMSCRIPTEN_SYSTEM_PROCESSOR=wasm32 \
    -DCMAKE_TOOLCHAIN_FILE="$EMSDK/upstream/emscripten/cmake/Modules/Platform/Emscripten.cmake"
cmake --build "$build" --target neutts-web
mkdir -p "$here/../docs/engine"
cp "$build"/neutts-web.{js,wasm} "$here/../docs/engine/"
ls -la "$here/../docs/engine"
