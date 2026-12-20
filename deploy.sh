#!/usr/bin/env bash
# Push the player (and optionally media) from this Mac to the Pi.
#   ./deploy.sh            web app only (fast)
#   ./deploy.sh --media    web app + music/ + build/video/
#   ./deploy.sh --setup    one-time Pi setup (installs Caddy; asks for your sudo password)
# The Pi address comes from PI_HOST in .env, e.g. PI_HOST=me@lofi-streamer.local
set -euo pipefail
cd "$(dirname "$0")"

[[ -f .env ]] && . ./.env
PI="${PI_HOST:?Set PI_HOST in .env (see .env.example)}"
ROOT=/srv/lofi
# Compress text web assets (-z), but skip compression on already-compressed media (.mp3/.mp4/.m4a/.jpg).
RSYNC_WEB=(rsync -rtz --delete --exclude .DS_Store)
RSYNC_MEDIA=(rsync -rt --delete --exclude .DS_Store)

case "${1:-}" in
  --setup)
    ssh "$PI" 'mkdir -p /tmp/lofi-setup'
    scp -q install.sh config/Caddyfile "$PI:/tmp/lofi-setup/"
    ssh -t "$PI" 'sudo bash /tmp/lofi-setup/install.sh; rc=$?; rm -rf /tmp/lofi-setup; exit $rc'
    exit
    ;;
  --media)
    ls build/video/*/poster.jpg >/dev/null 2>&1 || { echo "No scenes in build/video/. Run scripts/make-scenes.sh first." >&2; exit 1; }
    echo "==> music"
    # cover.jpg is excluded so --delete leaves the album art (below) alone.
    "${RSYNC_MEDIA[@]}" --exclude cover.jpg music/ "$PI:$ROOT/music/"
    echo "==> album art"
    # album_art/<Album>.jpg -> /music/<Album>/cover.jpg, scaled down only when newer.
    mkdir -p build/art
    shopt -s nullglob nocaseglob
    seen_art="|"
    for f in album_art/*.{jpg,jpeg,png,webp}; do
      album="$(basename "${f%.*}")"
      [[ -d "music/$album" ]] || { echo "  skipping $f (no music/$album/)"; continue; }
      seen_art+="${album}|"
      dest="build/art/$album/cover.jpg"
      mkdir -p "build/art/$album"
      if [[ ! -f "$dest" || "$f" -nt "$dest" ]]; then
        sips -Z 600 -s format jpeg -s formatOptions 82 "$f" --out "$dest" >/dev/null
      fi
    done
    for d in build/art/*/; do
      album="$(basename "$d")"
      [[ "$seen_art" == *"|${album}|"* ]] || rm -rf "$d"
    done
    [[ -d build/art ]] && rsync -rt build/art/ "$PI:$ROOT/music/"
    echo "==> video"
    "${RSYNC_MEDIA[@]}" build/video/ "$PI:$ROOT/video/"
    if [[ -d build/ambient ]]; then
      echo "==> ambient"
      ssh "$PI" "mkdir -p $ROOT/ambient"
      "${RSYNC_MEDIA[@]}" build/ambient/ "$PI:$ROOT/ambient/"
    fi
    ;;
  "") ;;
  *) echo "Unknown option: $1" >&2; exit 2 ;;
esac

echo "==> web"
"${RSYNC_WEB[@]}" web/ "$PI:$ROOT/web/"
# Make sure Caddy (a different user) can read everything.
ssh "$PI" "chmod -R a+rX $ROOT/web $ROOT/music $ROOT/video; [[ -d $ROOT/ambient ]] && chmod -R a+rX $ROOT/ambient || true"
echo "Deployed. Open http://${PI#*@}/"
