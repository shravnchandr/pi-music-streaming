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
RSYNC=(rsync -rtz --delete --exclude .DS_Store)

case "${1:-}" in
  --setup)
    ssh "$PI" 'mkdir -p /tmp/lofi-setup'
    scp -q install.sh config/Caddyfile "$PI:/tmp/lofi-setup/"
    ssh -t "$PI" 'sudo bash /tmp/lofi-setup/install.sh; rm -rf /tmp/lofi-setup'
    exit
    ;;
  --media)
    ls build/video/*/poster.jpg >/dev/null 2>&1 || { echo "No scenes in build/video/. Run scripts/make-scenes.sh first." >&2; exit 1; }
    echo "==> music"
    # cover.jpg is excluded so --delete leaves the album art (below) alone.
    "${RSYNC[@]}" --exclude cover.jpg music/ "$PI:$ROOT/music/"
    echo "==> album art"
    # album_art/<Album>.jpg -> /music/<Album>/cover.jpg, scaled down for phones.
    rm -rf build/art
    shopt -s nullglob
    for f in album_art/*.{jpg,jpeg,png,webp}; do
      album="$(basename "${f%.*}")"
      [[ -d "music/$album" ]] || { echo "  skipping $f (no music/$album/)"; continue; }
      mkdir -p "build/art/$album"
      sips -Z 600 -s format jpeg -s formatOptions 82 "$f" --out "build/art/$album/cover.jpg" >/dev/null
    done
    [[ -d build/art ]] && rsync -rtz build/art/ "$PI:$ROOT/music/"
    echo "==> video"
    "${RSYNC[@]}" build/video/ "$PI:$ROOT/video/"
    if [[ -d build/ambient ]]; then
      echo "==> ambient"
      ssh "$PI" "mkdir -p $ROOT/ambient"
      "${RSYNC[@]}" build/ambient/ "$PI:$ROOT/ambient/"
    fi
    ;;
  "") ;;
  *) echo "Unknown option: $1" >&2; exit 2 ;;
esac

echo "==> web"
"${RSYNC[@]}" web/ "$PI:$ROOT/web/"
# Make sure Caddy (a different user) can read everything.
ssh "$PI" "chmod -R a+rX $ROOT/web $ROOT/music $ROOT/video; [[ -d $ROOT/ambient ]] && chmod -R a+rX $ROOT/ambient || true"
echo "Deployed. Open http://${PI#*@}/"
