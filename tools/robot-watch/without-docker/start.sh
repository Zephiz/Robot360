#!/bin/sh
# Starts one half of the program from this folder, without Docker:   sh start.sh watch   or   sh start.sh decide
# robot.env beside it holds CAMERA, FIELD and GOS, the three addresses that compose.robot.yml describes.
cd "$(dirname "$0")" || exit 1
set -a; . ./robot.env; set +a
export PYTHONPATH=lib38 PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 OPENBLAS_NUM_THREADS=1 RKNN_LIB="$PWD/librknnrt.so" LD_LIBRARY_PATH="$PWD" PATH="$PWD:$PWD/bin:$PATH"
case "$1" in
  watch) exec taskset -c "${WATCH_CORES:-0-5}" python3 code/main.py config.json ;;
  decide)
    export HOST=127.0.0.1 MODEL=models/d1-Omni-2B-Q4_0.gguf
    c=${DECIDE_CORES:-6-7}
    exec taskset -c "$c" sh serve.sh --cpu-range "$c" --cpu-strict 1 --cpu-range-batch "$c" --cpu-strict-batch 1 ;;
  *) echo 'start.sh watch or start.sh decide'; exit 1 ;;
esac
