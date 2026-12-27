#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="${LIA_MINICPM_HOME:-$HOME/.local/share/lia-minicpm}"
LLAMA_DIR="$ROOT/llama.cpp"
MODEL_DIR="$ROOT/models/minicpm-o-4.5-gguf"
REPO="https://github.com/ggml-org/llama.cpp.git"
FORCE=0
CHECK_ONLY=0
AUTO_MODE=0

usage() {
  cat <<'EOF'
LIA MiniCPM-o 4.5 bootstrap for Linux (CPU/GPU GGUF runtime).

Usage:
  bash scripts/install-minicpm-o.sh [--check-only] [--force]

Options:
  --check-only  Detect RAM, disk and NVIDIA VRAM; do not install/download.
  --force       Continue despite resource warnings (not recommended).
  --auto        Non-interactive first-start installation; warns but attempts CPU fallback.

The script builds llama.cpp and downloads the official Q4_K_M language GGUF
plus the F16 vision projector. It does not install NVIDIA drivers or change
system packages. The model server binds to 127.0.0.1 only.
EOF
}

while (($#)); do
  case "$1" in
    --check-only) CHECK_ONLY=1 ;;
    --force) FORCE=1 ;;
    --auto) FORCE=1; AUTO_MODE=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

fail() { echo "ERROR: $*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

RAM_KB=$(awk '/MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)
RAM_GB=$(awk -v k="$RAM_KB" 'BEGIN {printf "%.1f", k/1024/1024}')
DISK_GB=$(df -Pk "$HOME" | awk 'NR==2 {printf "%d", $4/1024/1024}')
VRAM_GB=0
GPU_NAME="не обнаружена / драйвер недоступен"

if have nvidia-smi; then
  GPU_LINE=$(nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>/dev/null | head -n1 || true)
  if [[ -n "$GPU_LINE" ]]; then
    GPU_NAME="${GPU_LINE%,*}"
    VRAM_RAW="${GPU_LINE##*,}"
    VRAM_GB=$(awk -v s="$VRAM_RAW" '{gsub(/[^0-9.]/,"",s); printf "%d", s/1024}' <<< "$VRAM_RAW")
  fi
fi

if (( VRAM_GB == 0 )); then
  for f in /sys/class/drm/card*/device/mem_info_vram_total; do
    [[ -r "$f" ]] || continue
    bytes=$(cat "$f" 2>/dev/null || echo 0)
    if [[ "$bytes" =~ ^[0-9]+$ ]] && (( bytes > 0 )); then
      detected=$(awk -v b="$bytes" 'BEGIN {printf "%d", b/1024/1024/1024}')
      (( detected > VRAM_GB )) && VRAM_GB=$detected
    fi
  done
fi

echo "LIA / MiniCPM-o 4.5 hardware check"
echo "  System RAM : ${RAM_GB} GiB"
echo "  Free disk  : ${DISK_GB} GiB"
echo "  GPU        : $GPU_NAME"
echo "  VRAM       : ${VRAM_GB} GiB (detected)"
echo
echo "Official MiniCPM-o 4.5 edge demo guidance: 12 GiB+ NVIDIA VRAM for"
echo "low-resource GPU mode; the vendor lists Apple M3/M4/M5 with 16 GiB+"
echo "unified memory for half-duplex. A 2 GiB Quadro is below that target."
echo "CPU GGUF may start on stronger PCs, but realtime audio/video is not promised."
echo

if (( CHECK_ONLY )); then exit 0; fi

if (( RAM_KB < 16*1024*1024 )) && (( FORCE == 0 )); then
  fail "Less than 16 GiB RAM detected. Use a stronger PC or pass --force to try an unsupported CPU-only setup."
fi
if (( DISK_GB < 25 )) && (( FORCE == 0 )); then
  fail "Less than 25 GiB free disk space. The GGUF weights, build and cache need room."
fi
if (( VRAM_GB < 12 )); then
  echo "WARNING: GPU VRAM is below 12 GiB. Runtime will use CPU; expect high latency."
  if (( FORCE == 0 )) && (( RAM_KB < 24*1024*1024 )); then
    fail "For experimental CPU inference, 24 GiB system RAM is recommended. Pass --force to override."
  fi
fi

for cmd in git cmake c++ python3; do
  have "$cmd" || fail "Missing dependency: $cmd. Install git, cmake, build-essential and python3 first."
done

mkdir -p "$ROOT" "$MODEL_DIR"

if [[ ! -d "$LLAMA_DIR/.git" ]]; then
  git clone --depth 1 "$REPO" "$LLAMA_DIR"
else
  git -C "$LLAMA_DIR" pull --ff-only
fi

BUILD_FLAGS=(-DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=ON)
if have nvidia-smi && have nvcc; then
  echo "CUDA toolkit detected; enabling llama.cpp CUDA backend."
  BUILD_FLAGS+=(-DGGML_CUDA=ON)
else
  echo "CUDA toolkit not detected; building CPU backend."
fi
cmake -S "$LLAMA_DIR" -B "$LLAMA_DIR/build" "${BUILD_FLAGS[@]}"
cmake --build "$LLAMA_DIR/build" --config Release --target llama-server -j "${LIA_BUILD_JOBS:-2}"

VENV="$ROOT/hf-venv"
if [[ ! -x "$VENV/bin/python" ]]; then
  python3 -m venv "$VENV" || fail "Could not create Python venv. On Debian/Kali install python3-venv."
fi
"$VENV/bin/python" -m pip install --upgrade pip huggingface_hub

if [[ ! -s "$MODEL_DIR/MiniCPM-o-4_5-Q4_K_M.gguf" || ! -s "$MODEL_DIR/MiniCPM-o-4_5-vision-F16.gguf" ]]; then
  "$VENV/bin/hf" download openbmb/MiniCPM-o-4_5-gguf \
    model/MiniCPM-o-4_5-Q4_K_M.gguf vision/MiniCPM-o-4_5-vision-F16.gguf \
    --local-dir "$MODEL_DIR"
  ln -sf "$MODEL_DIR/model/MiniCPM-o-4_5-Q4_K_M.gguf" "$MODEL_DIR/MiniCPM-o-4_5-Q4_K_M.gguf"
  ln -sf "$MODEL_DIR/vision/MiniCPM-o-4_5-vision-F16.gguf" "$MODEL_DIR/MiniCPM-o-4_5-vision-F16.gguf"
else
  echo "GGUF model files already exist; download skipped."
fi

SERVER="$LLAMA_DIR/build/bin/llama-server"
[[ -x "$SERVER" ]] || fail "llama-server was not built at $SERVER"

cat <<EOF

Installation complete.

Start the local OpenAI-compatible text/vision endpoint:
  "$SERVER" \
    --model "$MODEL_DIR/MiniCPM-o-4_5-Q4_K_M.gguf" \
    --mmproj "$MODEL_DIR/MiniCPM-o-4_5-vision-F16.gguf" \
    --host 127.0.0.1 --port 8081 --ctx-size 4096 --alias MiniCPM-o-4_5

For a LIA instance running on THIS SAME PC, set in its .env:
  MINICPM_BASE_URL=http://127.0.0.1:8081/v1
  MINICPM_MODEL=MiniCPM-o-4_5
  LIA_LOCAL_MODEL_FIRST=true

This llama.cpp route is a local text/image endpoint. It does not expose
MiniCPM-o's native full-duplex audio/video stream. Do not expose port 8081
to the public Internet. A hosted BasicDeploy server cannot reach your PC's
127.0.0.1; use a private authenticated tunnel or run LIA locally.
EOF
