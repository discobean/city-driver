#!/bin/sh
# Builds the Revforge bridge. Recompiles only what changed. Needs clang++ (macOS: Xcode command line tools).
set -e
cd "$(dirname "$0")"
case "$(uname)" in Darwin) out=librevforge_bridge.dylib ;; *) out=librevforge_bridge.so ;; esac
mkdir -p build
# -ffp-contract=off: Revforge promises the same result on every computer, and its tests rely on it.
flags="-O2 -std=c++20 -fPIC -fvisibility=hidden -ffp-contract=off -fno-fast-math -Irevforge/core/include -Irevforge/core/src"
newest=$(ls -t revforge/core/include/revforge/*.hpp revforge/core/src/*.hpp revforge/core/src/*.inc build.sh | head -1)
stale=""
for f in bridge.cpp revforge/core/src/*.cpp; do
    case "$f" in */revforge_c.cpp) continue ;; esac
    o="build/$(basename "$f" .cpp).o"
    if [ ! -f "$o" ] || [ "$f" -nt "$o" ] || [ "$newest" -nt "$o" ]; then stale="$stale $f"; fi
done
if [ -n "$stale" ]; then
    printf '%s\n' $stale | xargs -P 8 -I{} sh -c 'clang++ '"$flags"' -c "$1" -o "build/$(basename "$1" .cpp).o"' _ {}
fi
if [ -n "$stale" ] || [ ! -f "build/$out" ]; then clang++ -shared build/*.o -o "build/$out"; fi
