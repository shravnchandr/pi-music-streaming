#!/usr/bin/env bash
# Turn a long background video into a small, seamless loop for the player.
#   scripts/make-video.sh <input.mp4> [start_seconds=600] [loop_seconds=240] [name]
# Output: build/video/<name>.mp4 (no audio, 720p30, faststart) + build/video/<name>.jpg
# <name> defaults to a slug of the input filename; each pair shows up as a scene in the player.
set -euo pipefail

in="${1:?usage: make-video.sh <input> [start] [duration]}"
start="${2:-600}"
dur="${3:-240}"
fade=2
name="${4:-$(basename "${in%.*}" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-|-$//g')}"
out_dir="$(cd "$(dirname "$0")/.." && pwd)/build/video"
mkdir -p "$out_dir"

# Input 0 (A) = the first `fade` seconds; input 1 (B) = the `dur` seconds after it.
# A is crossfaded over B's tail, so B's last frame flows into B's first frame.
v='fps=30,scale=-2:720,setsar=1,format=yuv420p'
ffmpeg -hide_banner -loglevel warning -stats -y \
  -ss "$start" -t "$fade" -i "$in" \
  -ss "$((start + fade))" -t "$dur" -i "$in" \
  -filter_complex "[0:v]${v}[a];[1:v]${v}[b];[b][a]xfade=transition=fade:duration=${fade}:offset=$((dur - fade)),format=yuv420p[v]" \
  -map "[v]" -an -c:v libx264 -preset slow -crf 28 -profile:v high -movflags +faststart \
  "$out_dir/$name.mp4"
[[ -s "$out_dir/$name.mp4" ]] || { echo "encode produced no output" >&2; exit 1; }

ffmpeg -hide_banner -loglevel error -y -ss 5 -i "$out_dir/$name.mp4" -frames:v 1 -q:v 4 "$out_dir/$name.jpg"

ls -lh "$out_dir"
