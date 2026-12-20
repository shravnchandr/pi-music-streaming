#!/usr/bin/env bash
# Encode every audio file in ambient/ into a seamless loop in build/ambient/.
#   scripts/make-ambient.sh [loop_seconds] [fade_seconds=4]
# Defaults: 90s for rain/vinyl (continuous textures), 180s for cafe/city/others.
# Filenames become slugs ("rain.mp3" -> build/ambient/rain.m4a).
# To redo a layer, delete build/ambient/<name>.m4a and run this again.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
loop_override="${1:-}"
fade_s="${2:-4}"
out_dir="$root/build/ambient"
shopt -s nullglob nocaseglob
# Never leave a half-written loop behind (deploy.sh --media would copy it to the Pi).
trap 'rm -f "$out_dir"/.*.tmp.m4a' EXIT

command -v ffmpeg >/dev/null || { echo "ffmpeg is required (brew install ffmpeg)" >&2; exit 1; }
slug() { basename "${1%.*}" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-|-$//g'; }

mkdir -p "$out_dir"
todo=()
for f in "$root"/ambient/*.{mp3,m4a,aac,ogg,opus,flac,wav}; do
  [[ -f "$out_dir/$(slug "$f").m4a" ]] || todo+=("$f")
done

if ((${#todo[@]} == 0)); then
  echo "All files in ambient/ are already encoded in build/ambient/."
  exit 0
fi

echo "Encoding ${#todo[@]} ambient loop(s) (${fade_s}s crossfade):"
for f in "${todo[@]}"; do
  name="$(slug "$f")"
  out="$out_dir/$name.m4a"
  tmp="$out_dir/.$name.tmp.m4a"
  dur="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$f" | awk '{printf "%d", $1}')"
  # Skip 30s intro when the source is long enough; otherwise start at 0 and fit the loop cleanly.
  skip=30
  if [[ -n "$loop_override" ]]; then
    l="$loop_override"
  elif [[ "$name" == "rain" || "$name" == "vinyl" ]]; then
    l=90
  else
    l=180
  fi
  # Encode continuous textures (rain/vinyl) as mono to halve decoded RAM on iOS/iPadOS.
  if [[ "$name" == "rain" || "$name" == "vinyl" ]]; then
    ch=1; br=96k
  else
    ch=2; br=128k
  fi
  xf="$fade_s"
  if (( dur < skip + l + xf )); then
    skip=0
    if (( dur < l + xf )); then
      l=$(( dur > xf * 2 ? dur - xf : dur ))
    fi
  fi
  echo "  ==> $(basename "$f") -> build/ambient/$name.m4a (skip ${skip}s, loop ${l}s, ${ch}ch ${br}, -20 LUFS)"
  rm -f "$tmp"
  if (( dur >= l + xf && l > xf )); then
    body=$(( l - xf ))
    total=$(( l + xf ))
    # Normalize loudness before the equal-power seam so all layers sit at a balanced level (~-20 LUFS).
    filter="[0:a]loudnorm=I=-20:TP=-2:LRA=7,atrim=start=0:duration=${total},asetpts=PTS-STARTPTS[norm];\
[norm]asplit=2[n1][n2];\
[n1]atrim=start=0:duration=${l},asetpts=PTS-STARTPTS,asplit=2[m1][m2];\
[m1]atrim=start=0:duration=${xf},afade=t=in:st=0:d=${xf}:curve=qsin[head];\
[m2]atrim=start=${xf}:duration=${body},asetpts=PTS-STARTPTS[body];\
[n2]atrim=start=${l}:duration=${xf},asetpts=PTS-STARTPTS,afade=t=out:st=0:d=${xf}:curve=qsin[tail];\
[head][tail]amix=inputs=2:duration=first:normalize=0[seam];\
[seam][body]concat=n=2:v=0:a=1[out]"
    ffmpeg -v error -y -ss "$skip" -t "$total" -i "$f" \
      -filter_complex "$filter" -map "[out]" \
      -c:a aac -b:a "$br" -ar 44100 -ac "$ch" -movflags +faststart "$tmp"
  else
    ffmpeg -v error -y -i "$f" -af "loudnorm=I=-20:TP=-2:LRA=7" \
      -c:a aac -b:a "$br" -ar 44100 -ac "$ch" -movflags +faststart "$tmp"
  fi
  mv -f "$tmp" "$out"
done

echo
ls -lh "$out_dir"
echo "Done. Run ./deploy.sh --media to copy them to the Pi."
