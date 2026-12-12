#!/usr/bin/env bash
# Encode every video in backgrounds/ that isn't a scene yet.
#   scripts/make-scenes.sh [part_minutes=12]
# Scene names are slugs of the filenames ("Walking in SoHo.mp4" -> walking-in-soho).
# To redo a scene, delete build/video/<name>/ and run this again.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
minutes="${1:-12}"
shopt -s nullglob nocaseglob

slug() { basename "${1%.*}" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-|-$//g'; }

todo=()
for f in "$root"/backgrounds/*.{mp4,mov,mkv,webm,m4v}; do
  [[ -f "$root/build/video/$(slug "$f")/poster.jpg" ]] || todo+=("$f")
done

if ((${#todo[@]} == 0)); then
  echo "All videos in backgrounds/ are already scenes."
  exit 0
fi

echo "New scenes to encode: ${#todo[@]}"
for f in "${todo[@]}"; do
  echo
  echo "==> $(basename "$f")"
  "$root/scripts/make-video.sh" "$f" "$(slug "$f")" "$minutes"
done
echo
echo "Done. Run ./deploy.sh --media to copy them to the Pi."
