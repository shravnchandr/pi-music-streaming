#!/usr/bin/env bash
# Lofi Station installer. Idempotent: safe to re-run after pulling changes.
# Run on the Raspberry Pi from the repo root:  sudo ./install.sh
#
# Current scope: Phase 1 (Icecast + Liquidsoap + media dirs + systemd).
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOFI_USER=lofi
ETC_DIR=/etc/lofi-station
MEDIA_ROOT=/srv/lofi
MOODS=(morning day evening night fallback)
MIN_LIQ_VERSION=2.2

log()  { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "Run with sudo: sudo ./install.sh"

# --- Preflight ---------------------------------------------------------------
log "Preflight"
arch="$(uname -m)"
[[ "$arch" == "aarch64" ]] || warn "Expected aarch64, got $arch"
if [[ -r /etc/os-release ]]; then . /etc/os-release; log "OS: ${PRETTY_NAME:-unknown}"; fi
df -h / | tail -1 | awk '{print "    root fs free: " $4}'
command -v docker >/dev/null && log "Docker present (not used)" || true

# --- Packages ----------------------------------------------------------------
log "Installing packages"
export DEBIAN_FRONTEND=noninteractive
# Pre-answer icecast2's debconf prompt so we can configure it ourselves.
echo "icecast2 icecast2/icecast-setup boolean false" | debconf-set-selections
apt-get update -qq
apt-get install -y -qq icecast2 liquidsoap gettext-base openssl sox libsox-fmt-mp3 curl >/dev/null

liq_version="$(liquidsoap --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+(\.[0-9]+)?' | head -1 || true)"
log "Liquidsoap version: ${liq_version:-unknown}"
if [[ -z "$liq_version" ]] || \
   [[ "$(printf '%s\n%s\n' "$MIN_LIQ_VERSION" "$liq_version" | sort -V | head -1)" != "$MIN_LIQ_VERSION" ]]; then
  warn "Liquidsoap $liq_version is older than $MIN_LIQ_VERSION. station.liq targets 2.2+."
  warn "Install an official arm64 .deb from https://github.com/savonet/liquidsoap/releases and re-run."
  die "Stopping before deploying an incompatible config."
fi

# --- User & directories ------------------------------------------------------
log "Service user and media directories"
id "$LOFI_USER" &>/dev/null || useradd --system --home-dir "$MEDIA_ROOT" --shell /usr/sbin/nologin "$LOFI_USER"
# Let the login user manage music without sudo.
if [[ -n "${SUDO_USER:-}" ]]; then usermod -aG "$LOFI_USER" "$SUDO_USER"; fi

install -d -o "$LOFI_USER" -g "$LOFI_USER" -m 2775 "$MEDIA_ROOT" "$MEDIA_ROOT/music" "$MEDIA_ROOT/ambience"
for m in "${MOODS[@]}"; do
  d="$MEDIA_ROOT/music/$m"
  install -d -o "$LOFI_USER" -g "$LOFI_USER" -m 2775 "$d"
  if [[ ! -f "$d/README.txt" ]]; then
    case "$m" in
      fallback) desc="Played when the active mood folder (and day/) are empty. Keep a few safe tracks here." ;;
      *)        desc="Tracks for the '$m' mood. Drop mp3/ogg/flac files here; the playlist reloads automatically." ;;
    esac
    printf '%s\nOnly add music you are licensed to stream. Record each track in CREDITS.md.\n' "$desc" > "$d/README.txt"
    chown "$LOFI_USER:$LOFI_USER" "$d/README.txt"
  fi
done
if [[ ! -f "$MEDIA_ROOT/ambience/README.txt" ]]; then
  printf 'rain.ogg: seamless rain loop mixed under the music (Phase 4).\nMust be permissively licensed or self-made.\n' \
    > "$MEDIA_ROOT/ambience/README.txt"
  chown "$LOFI_USER:$LOFI_USER" "$MEDIA_ROOT/ambience/README.txt"
fi

# Test tones so the stream has something to play on a fresh install.
if ! find "$MEDIA_ROOT/music" -type f \( -iname '*.mp3' -o -iname '*.ogg' -o -iname '*.flac' \) | grep -q .; then
  log "No music found; generating test tones in fallback/"
  for f in 220 330 440; do
    out="$MEDIA_ROOT/music/fallback/test-tone-${f}hz.mp3"
    sox -n -r 44100 -c 2 "$out" synth 30 sine "$f" fade 2 30 2 vol 0.3
    chown "$LOFI_USER:$LOFI_USER" "$out"
  done
fi

# --- Secrets -----------------------------------------------------------------
if [[ ! -f "$REPO_DIR/.env" ]]; then
  log "Creating .env with random passwords"
  cp "$REPO_DIR/.env.example" "$REPO_DIR/.env"
  while grep -q '=change-me$' "$REPO_DIR/.env"; do
    sed -i "0,/=change-me$/s//=$(openssl rand -hex 24)/" "$REPO_DIR/.env"
  done
  chmod 600 "$REPO_DIR/.env"
  [[ -n "${SUDO_USER:-}" ]] && chown "$SUDO_USER" "$REPO_DIR/.env"
else
  log ".env exists; keeping it"
fi

install -d -o root -g "$LOFI_USER" -m 750 "$ETC_DIR"
install -o root -g "$LOFI_USER" -m 640 "$REPO_DIR/.env" "$ETC_DIR/lofi.env"
install -o root -g "$LOFI_USER" -m 644 "$REPO_DIR/config/liquidsoap/station.liq" "$ETC_DIR/station.liq"

# --- Icecast -----------------------------------------------------------------
log "Configuring Icecast"
set -a; . "$REPO_DIR/.env"; set +a
vars='${ICECAST_SOURCE_PASSWORD} ${ICECAST_RELAY_PASSWORD} ${ICECAST_ADMIN_USER} ${ICECAST_ADMIN_PASSWORD} ${ICECAST_HOSTNAME} ${ICECAST_BIND_ADDRESS}'
tmp="$(mktemp)"
envsubst "$vars" < "$REPO_DIR/config/icecast.xml.template" > "$tmp"
if [[ -f /etc/icecast2/icecast.xml && ! -f /etc/icecast2/icecast.xml.orig ]]; then
  cp /etc/icecast2/icecast.xml /etc/icecast2/icecast.xml.orig
  log "Backed up stock config to /etc/icecast2/icecast.xml.orig"
fi
install -o root -g icecast -m 640 "$tmp" /etc/icecast2/icecast.xml
rm -f "$tmp"
# Debian's init wrapper needs ENABLE=true on older packages.
[[ -f /etc/default/icecast2 ]] && sed -i 's/^ENABLE=.*/ENABLE=true/' /etc/default/icecast2
systemctl enable --now icecast2
systemctl restart icecast2

# --- Liquidsoap --------------------------------------------------------------
log "Checking station.liq"
sudo -u "$LOFI_USER" liquidsoap --check "$ETC_DIR/station.liq" || die "station.liq failed to type-check"

log "Installing systemd unit"
install -m 644 "$REPO_DIR/systemd/lofi-liquidsoap.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable lofi-liquidsoap
systemctl restart lofi-liquidsoap

sleep 5
if curl -sfI "http://127.0.0.1:8000/${LOFI_STREAM_MOUNT}" >/dev/null; then
  log "Stream is live: http://$(hostname -I | awk '{print $1}'):8000/${LOFI_STREAM_MOUNT}"
else
  warn "Mount not up yet. Check: journalctl -u lofi-liquidsoap -n 50"
fi
