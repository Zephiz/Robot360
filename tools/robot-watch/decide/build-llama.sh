#!/usr/bin/env bash
# Builds llama-server and llama-bench v1.2.0 for the M20's computers (RK3588, Ubuntu 20.04, glibc 2.31) on x86-64 Linux.
# Needs git, cmake, ninja, python3 with pip and aarch64-linux-gnu-strip (binutils-aarch64-linux-gnu). Usage: build-llama.sh <new work folder>
set -euo pipefail
mkdir "$1"; cd "$1"; W=$PWD
python3 -m venv v; v/bin/pip -q install ziglang==0.17.1; ZIG=$(ls "$W"/v/lib/python3*/site-packages/ziglang/zig)
git clone -q --depth 1 -b v1.2.0 https://github.com/ggml-org/llama.cpp src
test "$(git -C src rev-parse HEAD)" = 7b923e60af99239b876f33c192b736623ab573cf
for t in cc c++; do cat > z$t <<X
#!/bin/bash
# zig writes -march=armv8.2-a+dotprod+fp16 as -mcpu
a=(); for x in "\$@"; do case "\$x" in -march=*) ;; *) a+=("\$x");; esac; done
exec "$ZIG" $t -target aarch64-linux-gnu.2.31 -mcpu=generic+v8_2a+dotprod+fullfp16 "\${a[@]}"
X
done
for t in ar ranlib; do printf '#!/bin/bash\nexec "%s" %s "$@"\n' "$ZIG" $t > z$t; done; chmod +x z*
cmake -S src -B b -G Ninja -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=aarch64 -DCMAKE_C_COMPILER="$W/zcc" -DCMAKE_CXX_COMPILER="$W/zc++" -DCMAKE_AR="$W/zar" -DCMAKE_RANLIB="$W/zranlib" \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16 -DGGML_OPENMP=OFF \
  -DLLAMA_OPENSSL=OFF -DLLAMA_BUILD_UI=OFF -DLLAMA_USE_PREBUILT_UI=OFF -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF
cmake --build b --target llama-server llama-bench
mkdir out; for b in llama-server llama-bench; do aarch64-linux-gnu-strip -s -o out/$b b/bin/$b; done; ls -l out
