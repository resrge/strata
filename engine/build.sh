#!/bin/sh
# Rebuilds the engine from engine/strata.c. Needs clang + wasm-ld (LLVM 15+).
#   renderer/strata.wasm     single-threaded, owns its memory
#   renderer/strata-mt.wasm  same code, imports a shared memory so worker threads can run it too
set -e
cd "$(dirname "$0")"
FLAGS="--target=wasm32 -O3 -ffreestanding -nostdlib -fno-builtin-malloc \
  -mbulk-memory -msimd128 -mnontrapping-fptoint \
  -Wall -Wextra -Wno-unused-parameter \
  -Wl,--no-entry -Wl,--export-dynamic -Wl,--initial-memory=16777216 -Wl,--max-memory=4294901760 \
  -Wl,--stack-first -z stack-size=1048576"
clang $FLAGS -o ../renderer/strata.wasm strata.c
echo "built renderer/strata.wasm ($(wc -c < ../renderer/strata.wasm) bytes)"
clang $FLAGS -matomics -Wl,--shared-memory -Wl,--import-memory -o ../renderer/strata-mt.wasm strata.c
echo "built renderer/strata-mt.wasm ($(wc -c < ../renderer/strata-mt.wasm) bytes)"
