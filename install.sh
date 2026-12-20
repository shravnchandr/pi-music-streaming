#!/usr/bin/env bash
# One-time Pi setup (safe to re-run). Normally run from the Mac with:
#   ./deploy.sh --setup
# which copies this script + config/Caddyfile to the Pi and runs it with sudo.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT=/srv/lofi
CADDYFILE="$HERE/Caddyfile"
[[ -f "$CADDYFILE" ]] || CADDYFILE="$HERE/config/Caddyfile"

log()  { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "Run with sudo."
OWNER="${SUDO_USER:?Run via sudo from your normal user, not as root directly.}"
[[ -f "$CADDYFILE" ]] || die "Caddyfile not found next to this script."

export DEBIAN_FRONTEND=noninteractive

# Leftovers from the earlier radio-stream attempt (Liquidsoap crashed on this OS).
leftovers=()
for p in liquidsoap icecast2; do dpkg -s "$p" &>/dev/null && leftovers+=("$p"); done
if ((${#leftovers[@]})); then
  log "Removing unused packages: ${leftovers[*]}"
  apt-get purge -y -qq "${leftovers[@]}" >/dev/null
  apt-get autoremove -y -qq >/dev/null
fi

log "Installing Caddy"
apt-get update -qq >/dev/null
apt-get install -y -qq caddy >/dev/null

log "Creating $ROOT (owned by $OWNER so deploys need no sudo)"
install -d -o "$OWNER" -g "$OWNER" -m 755 "$ROOT" "$ROOT/web" "$ROOT/music" "$ROOT/video" "$ROOT/ambient"

log "Configuring Caddy"
if [[ -f /etc/caddy/Caddyfile && ! -f /etc/caddy/Caddyfile.orig ]]; then
  cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.orig
fi
install -m 644 "$CADDYFILE" /etc/caddy/Caddyfile
caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile >/dev/null
systemctl enable --now caddy >/dev/null 2>&1
systemctl reload caddy

log "Done. Caddy is serving http://$(hostname).local/"
