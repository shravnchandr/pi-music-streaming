#!/usr/bin/env bash
# Turn a long background video into a "scene": a folder of short parts the
# player shuffles through (crossfading between them), like tracks in an album.
#   scripts/make-video.sh <input.mp4> [name] [part_seconds=150] [trim_seconds=30]
# Output: build/video/<name>/NN.mp4 (no audio, 720p30, faststart) + poster.jpg
# <name> defaults to a slug of the input filename. trim_seconds is cut from
# both ends to drop intros/outros.
set -euo pipefail

in="${1:?usage: make-video.sh <input> [name] [part_seconds] [trim_seconds]}"
name="${2:-$(basename "${in%.*}" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-|-$//g')}"
part="${3:-150}"
trim="${4:-30}"
out_dir="$(cd "$(dirname "$0")/.." && pwd)/build/video/$name"

total="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$in" | cut -d. -f1)"
length=$((total - 2 * trim))
((length > 0)) || { echo "Video too short to trim ${trim}s from each end" >&2; exit 1; }

rm -rf "$out_dir"
mkdir -p "$out_dir"
echo "Encoding $((length / 60)) min into ~$(((length + part - 1) / part)) parts of ${part}s -> $out_dir"

ffmpeg -hide_banner -loglevel warning -stats -y \
  -ss "$trim" -t "$length" -i "$in" \
  -vf "fps=30,scale=-2:720,setsar=1,format=yuv420p" \
  -an -c:v libx264 -preset medium -crf 28 -profile:v high \
  -force_key_frames "expr:gte(t,n_forced*${part})" \
  -f segment -segment_time "$part" -reset_timestamps 1 \
  -segment_format_options movflags=+faststart \
  "$out_dir/%02d.mp4"

# A very short leftover part would flash by; drop it.
parts=("$out_dir"/*.mp4)
last="${parts[${#parts[@]}-1]}"
last_len="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$last" | cut -d. -f1)"
if ((${#parts[@]} > 1 && last_len < part / 2)); then rm "$last"; fi

ffmpeg -hide_banner -loglevel error -y -ss 5 -i "$out_dir/00.mp4" -frames:v 1 -q:v 4 "$out_dir/poster.jpg"

ls -lh "$out_dir" | tail -n +2
du -sh "$out_dir"
