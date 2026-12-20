#!/usr/bin/env bash
# Turn a long background video into a "scene": a folder of long parts the
# player shuffles through (crossfading between them), like tracks in an album.
#   scripts/make-video.sh <input.mp4> [name] [target_part_minutes=12] [trim_seconds=30]
# The video is split evenly, so parts come out close to the target length
# with no short leftover at the end.
# Output: build/video/<name>/NN.mp4 (no audio, 720p30, faststart) + poster.jpg
# <name> defaults to a slug of the input filename. trim_seconds is cut from
# both ends to drop intros/outros.
set -euo pipefail

in="${1:?usage: make-video.sh <input> [name] [part_minutes] [trim_seconds]}"
name="${2:-$(basename "${in%.*}" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-|-$//g')}"
target=$(( ${3:-12} * 60 ))
trim="${4:-30}"
out_dir="$(cd "$(dirname "$0")/.." && pwd)/build/video/$name"

total="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$in" | cut -d. -f1)"
length=$((total - 2 * trim))
((length > 0)) || { echo "Video too short to trim ${trim}s from each end" >&2; exit 1; }
count=$(( (length + target / 2) / target )); ((count >= 1)) || count=1
part=$(( (length + count - 1) / count ))

rm -rf "$out_dir"
mkdir -p "$out_dir"
echo "Encoding $((length / 60)) min into $count parts of ~$((part / 60)) min -> $out_dir"

ffmpeg -hide_banner -loglevel warning -stats -y \
  -ss "$trim" -t "$length" -i "$in" \
  -vf "fps=30,scale=-2:720,setsar=1,format=yuv420p" \
  -an -c:v libx264 -preset medium -crf 28 -profile:v high \
  -force_key_frames "expr:gte(t,n_forced*${part})" \
  -f segment -segment_time "$part" -reset_timestamps 1 \
  -segment_format_options movflags=+faststart \
  "$out_dir/%02d.mp4"

poster_ss=$(( part >= 6 ? 5 : 0 ))
ffmpeg -hide_banner -loglevel error -y -ss "$poster_ss" -i "$out_dir/00.mp4" -frames:v 1 -q:v 4 "$out_dir/poster.jpg"

ls -lh "$out_dir" | tail -n +2
du -sh "$out_dir"
