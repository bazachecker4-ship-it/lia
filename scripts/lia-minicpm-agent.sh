#!/usr/bin/env bash
set -Eeuo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="${LIA_MINICPM_HOME:-$HOME/.local/share/lia-minicpm}"
MODEL_DIR="$ROOT/models/minicpm-o-4.5-gguf"
SERVER="$ROOT/llama.cpp/build/bin/llama-server"
MODEL="$MODEL_DIR/MiniCPM-o-4_5-Q4_K_M.gguf"
VISION="$MODEL_DIR/MiniCPM-o-4_5-vision-F16.gguf"
LOG_DIR="$ROOT/logs"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/agent.log"
API_KEY_FILE="$ROOT/api.key"
PID_DIR="$ROOT/run"
mkdir -p "$PID_DIR"

log() { printf '[%s] %s\n' "$(date -Is)" "$*" | tee -a "$LOG"; }
fail() { log "ERROR: $*"; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

read_env_value() {
  local key="$1" file="$2" value
  [[ -r "$file" ]] || return 0
  value="$(grep -m1 -E "^$key=" "$file" 2>/dev/null | cut -d= -f2- || true)"
  value="${value%$'\r'}"
  if [[ "$value" == \"*\" || "$value" == \'*\' ]]; then value="${value:1:${#value}-2}"; fi
  printf '%s' "$value"
}

install_cloudflared() {
  have cloudflared && return
  have curl || fail "curl is required to install cloudflared."
  local arch asset tmp
  arch="$(dpkg --print-architecture 2>/dev/null || uname -m)"
  case "$arch" in
    amd64|x86_64) asset="cloudflared-linux-amd64.deb" ;;
    arm64|aarch64) asset="cloudflared-linux-arm64.deb" ;;
    armhf|armv7l) asset="cloudflared-linux-armhf.deb" ;;
    *) fail "Unsupported architecture for automatic cloudflared install: $arch" ;;
  esac
  tmp="$(mktemp --suffix=.deb)"
  log "Downloading Cloudflare cloudflared package for $arch"
  curl -fL --retry 3 "https://github.com/cloudflare/cloudflared/releases/latest/download/$asset" -o "$tmp"
  if [[ "$EUID" -eq 0 ]]; then dpkg -i "$tmp"; else sudo dpkg -i "$tmp"; fi
  rm -f "$tmp"
  have cloudflared || fail "cloudflared install did not complete."
}

install_model_if_missing() {
  if [[ -x "$SERVER" && -s "$MODEL" && -s "$VISION" ]]; then
    log "Model and llama-server already installed; download/build skipped."
    return
  fi
  log "First launch: installing llama.cpp and downloading MiniCPM-o 4.5."
  bash "$REPO_ROOT/scripts/install-minicpm-o.sh" --auto 2>&1 | tee -a "$LOG"
  [[ -x "$SERVER" && -s "$MODEL" && -s "$VISION" ]] || fail "Model installation did not produce all required files."
}

detect_hardware() {
  local ram_kb cpu_threads disk_gb cpu_name gpu_name vram_mb os_name ctx threads gpu_layers
  ram_kb="$(awk '/MemTotal:/ {print $2}' /proc/meminfo)"
  cpu_threads="$(getconf _NPROCESSORS_ONLN 2>/dev/null || nproc)"
  disk_gb="$(df -Pk "$HOME" | awk 'NR==2 {printf "%d", $4/1024/1024}')"
  os_name="$(. /etc/os-release 2>/dev/null; printf '%s' "${PRETTY_NAME:-Linux}")"
  cpu_name="$(grep -m1 'model name' /proc/cpuinfo 2>/dev/null | cut -d: -f2- | xargs || echo unknown)"
  gpu_name="none"; vram_mb=0
  if have nvidia-smi; then
    local line
    line="$(nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>/dev/null | head -n1 || true)"
    if [[ -n "$line" ]]; then
      gpu_name="${line%,*}"
      vram_mb="$(sed 's/[^0-9.]//g' <<< "${line##*,}" | awk '{printf "%d",$1}')"
    fi
  fi
  if (( vram_mb == 0 )); then
    for f in /sys/class/drm/card*/device/mem_info_vram_total; do
      [[ -r "$f" ]] || continue
      local b
      b="$(cat "$f" 2>/dev/null || echo 0)"
      if [[ "$b" =~ ^[0-9]+$ ]] && (( b > vram_mb )); then vram_mb=$((b/1024/1024)); fi
    done
  fi
  threads=$cpu_threads
  (( threads > 16 )) && threads=16
  if (( ram_kb >= 32*1024*1024 )); then ctx=8192
  elif (( ram_kb >= 20*1024*1024 )); then ctx=4096
  elif (( ram_kb >= 12*1024*1024 )); then ctx=2048
  else ctx=1024
  fi
  gpu_layers=0
  if (( vram_mb >= 12288 )) && have nvidia-smi && have nvcc; then gpu_layers=99; fi
  SYSTEM_JSON="$(printf '{"os":"%s","cpu":"%s","cpu_threads":%s,"ram_gib":%.1f,"free_disk_gib":%s,"gpu":"%s","vram_mib":%s,"context_tokens":%s,"threads":%s,"gpu_layers":%s}' \
    "$(printf '%s' "$os_name" | sed 's/["\\]/\\&/g')" "$(printf '%s' "$cpu_name" | sed 's/["\\]/\\&/g')" "$cpu_threads" \
    "$(awk -v k="$ram_kb" 'BEGIN {printf "%.1f",k/1024/1024}')" "$disk_gb" \
    "$(printf '%s' "$gpu_name" | sed 's/["\\]/\\&/g')" "$vram_mb" "$ctx" "$threads" "$gpu_layers")"
  export SYSTEM_JSON MODEL_CTX="$ctx" MODEL_THREADS="$threads" MODEL_GPU_LAYERS="$gpu_layers"
  log "Detected system: $SYSTEM_JSON"
  if (( vram_mb < 12288 )); then log "GPU offload disabled; CPU inference selected. This is likely slow on low-memory machines."; fi
}

install_user_service() {
  for cmd in curl dpkg openssl; do have "$cmd" || fail "Missing command: $cmd"; done
  install_cloudflared
  local unit_dir="$HOME/.config/systemd/user"
  mkdir -p "$unit_dir"
  cat > "$unit_dir/lia-minicpm.service" <<EOF
[Unit]
Description=LIA MiniCPM-o local inference and secure public tunnel
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/bin/env bash "$REPO_ROOT/scripts/lia-minicpm-agent.sh"
Restart=always
RestartSec=12
Environment=PYTHONUNBUFFERED=1

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --now lia-minicpm.service
  log "Installed and started systemd user service lia-minicpm.service."
  log "For start at boot without interactive login, run: sudo loginctl enable-linger $USER"
}

if [[ "${1:-}" == "--install-service" ]]; then
  install_user_service
  exit 0
fi

for cmd in curl awk sed grep df openssl; do have "$cmd" || fail "Missing command: $cmd"; done

ENV_FILE="${LIA_ENV_FILE:-$REPO_ROOT/.env}"
LIA_PUBLIC_URL="${LIA_PUBLIC_URL:-$(read_env_value LIA_PUBLIC_URL "$ENV_FILE")}"
LIA_PUBLIC_URL="${LIA_PUBLIC_URL:-https://tdcx5ow4.basicdeploy.com}"
LIA_ACCESS_TOKEN="${LIA_ACCESS_TOKEN:-$(read_env_value LIA_ACCESS_TOKEN "$ENV_FILE")}"
[[ -n "$LIA_ACCESS_TOKEN" ]] || fail "LIA_ACCESS_TOKEN not found. Configure it in $ENV_FILE; it is never printed."
[[ "$LIA_PUBLIC_URL" == https://* ]] || fail "LIA_PUBLIC_URL must use HTTPS."

install_model_if_missing
install_cloudflared
detect_hardware

if [[ ! -s "$API_KEY_FILE" ]]; then
  umask 077
  openssl rand -hex 32 > "$API_KEY_FILE"
  chmod 600 "$API_KEY_FILE"
fi
API_KEY="$(cat "$API_KEY_FILE")"
[[ "$API_KEY" =~ ^[a-f0-9]{64}$ ]] || fail "Local API key file is invalid."

SERVER_LOG="$LOG_DIR/llama-server.log"
TUNNEL_LOG="$LOG_DIR/cloudflared.log"
"$SERVER" --model "$MODEL" --mmproj "$VISION" --host 127.0.0.1 --port 8081 \
  --ctx-size "$MODEL_CTX" --threads "$MODEL_THREADS" --n-gpu-layers "$MODEL_GPU_LAYERS" \
  --api-key "$API_KEY" --no-webui --alias MiniCPM-o-4_5 >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!
echo "$SERVER_PID" > "$PID_DIR/server.pid"

cleanup() {
  log "Stopping local inference and tunnel."
  [[ -n "${TUNNEL_PID:-}" ]] && kill "$TUNNEL_PID" 2>/dev/null || true
  [[ -n "${SERVER_PID:-}" ]] && kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

for _ in $(seq 1 180); do
  kill -0 "$SERVER_PID" 2>/dev/null || { tail -n 60 "$SERVER_LOG" | tee -a "$LOG"; fail "llama-server exited during startup."; }
  if curl -fsS -H "Authorization: Bearer $API_KEY" http://127.0.0.1:8081/health >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -fsS -H "Authorization: Bearer $API_KEY" http://127.0.0.1:8081/health >/dev/null || fail "llama-server health check timed out."
log "llama-server is healthy on loopback."

cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8081 >"$TUNNEL_LOG" 2>&1 &
TUNNEL_PID=$!
echo "$TUNNEL_PID" > "$PID_DIR/tunnel.pid"
PUBLIC_BASE=""
for _ in $(seq 1 90); do
  kill -0 "$TUNNEL_PID" 2>/dev/null || { tail -n 60 "$TUNNEL_LOG" | tee -a "$LOG"; fail "cloudflared exited."; }
  PUBLIC_BASE="$(grep -Eo 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" | tail -n1 || true)"
  [[ -n "$PUBLIC_BASE" ]] && break
  sleep 2
done
[[ -n "$PUBLIC_BASE" ]] || fail "Could not obtain a public Cloudflare Quick Tunnel URL."

REGISTER_PAYLOAD="$(printf '{"baseUrl":"%s/v1","apiKey":"%s","model":"MiniCPM-o-4_5","hardware":%s}' "$PUBLIC_BASE" "$API_KEY" "$SYSTEM_JSON")"
register_endpoint() {
  curl -fsS --connect-timeout 5 --max-time 15 \
    -H "Authorization: Bearer $LIA_ACCESS_TOKEN" -H 'Content-Type: application/json' \
    -d "$REGISTER_PAYLOAD" "$LIA_PUBLIC_URL/api/core/minicpm-endpoint" >/dev/null
}
REGISTERED=0
for _ in $(seq 1 12); do
  if register_endpoint; then REGISTERED=1; break; fi
  sleep 5
done
if (( REGISTERED )); then
  log "Public model endpoint registered with LIA: $PUBLIC_BASE/v1"
else
  log "WARNING: public tunnel is running, but LIA registration failed. Will retry every 45 seconds."
fi

log "Model public URL: $PUBLIC_BASE/v1 (API key protected; key is stored locally and registered over HTTPS)."
log "Agent is running. Stop with systemctl --user stop lia-minicpm.service."
while kill -0 "$SERVER_PID" 2>/dev/null && kill -0 "$TUNNEL_PID" 2>/dev/null; do
  sleep 45
  if ! register_endpoint; then log "LIA registration heartbeat failed; will retry."; fi
done
log "Inference server or tunnel exited; systemd will restart the agent."
exit 1
