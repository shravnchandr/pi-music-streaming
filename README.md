# Lofi

A personal lofi player. A Raspberry Pi 4 serves your music and a looping background
video, and a small web app plays them: shuffle by album, crossfades, lock-screen controls,
installable to your home screen.

```
Mac (source of truth)                    Raspberry Pi (lofi-streamer)
  music/            ──┐                    Caddy :80
  backgrounds/*.mp4   │ deploy.sh --media    /          → /srv/lofi/web    (this repo's web/)
    └ make-scenes.sh  ├──── rsync/SSH ────►  /music/*   → /srv/lofi/music  (+ JSON listings)
      → build/video/  │                      /video/*   → /srv/lofi/video
  web/              ──┘ deploy.sh
```

Music, videos, album art and `build/` never go in git. They're copied straight from your Mac to the Pi.

## First-time setup

On the Mac:

```sh
cp .env.example .env              # set PI_HOST=<user>@<pi-hostname>.local
ssh-copy-id <user>@<pi>.local     # key login, once
./deploy.sh --setup               # installs Caddy on the Pi (asks for your sudo password)
scripts/make-scenes.sh            # encodes each video in backgrounds/ into build/video/<scene>/
./deploy.sh --media               # copies web app, music and video
```

Open `http://<pi-hostname>.local/` and press play.

## Everyday use

| Task | Command |
|------|---------|
| Changed the web app | `./deploy.sh` |
| Added/removed music | drop files in `music/<Album>/`, then `./deploy.sh --media` |
| Album art | `album_art/<Album>.jpg` (same name as the music folder), then `./deploy.sh --media` |
| New background videos | drop them in `backgrounds/`, run `scripts/make-scenes.sh`, then `./deploy.sh --media` |
| Re-encode one scene | `scripts/make-video.sh <file> <scene-name> [part_min=12] [trim_s=30]` |
| Regenerate app icons | `scripts/make-icons.py` |

Each folder under `music/` shows up as a station in the player. Filenames like
`Title - Artist (128k).mp3` are shown as title and artist.

Each folder under `build/video/` is a **scene**: one walking-tour video cut into ~12 min
parts. By default the player shuffles parts across *all* scenes and crossfades between them,
so you drift between neighbourhoods. You can pin a single scene from the station sheet.
Per-album colours and optional short scene names live in `web/config.json`.

Data use: shuffled parts stream continuously (about 580 MB per hour of video at 720p).
With Data Saver on (Android/Chrome) the player loops a single part instead, and the video
pauses whenever the page isn't visible. You can also turn video off with **V**.

## Test locally (no Pi)

```sh
brew install caddy
sed -e 's#:80 {#:8787 {#' -e "s#/srv/lofi/music#$PWD/music#" \
    -e "s#/srv/lofi/video#$PWD/build/video#" -e "s#/srv/lofi/web#$PWD/web#" \
    config/Caddyfile > /tmp/Caddyfile.local
caddy run --adapter caddyfile --config /tmp/Caddyfile.local   # http://localhost:8787
```

## Platform notes

- **iPhone/iPad:** iOS doesn't let web pages change audio volume, so tracks switch with a
  short gap instead of a crossfade. Playback continues with the screen locked.
- **Android / desktop:** 4-second crossfades.
- The background video is off by default if your device asks for reduced motion.
- Press **?** in the player for keyboard shortcuts.

## Roadmap

- [ ] Remote access over HTTPS with Tailscale
- [ ] Time-of-day moods (albums picked by time of day)
- [ ] Weather-aware rain layer (Open-Meteo, client-side)
- [ ] Focus timer (Pomodoro with soft chimes)
- [ ] Ambient mixer (rain, café, tape hiss)

### Future: radio mode

A continuous shared stream (Liquidsoap → Icecast) that any radio app or VLC can play.
We parked it because Debian's `liquidsoap` 2.3.2 crashes on Raspberry Pi OS (trixie):
it segfaults against the Pi's own ffmpeg build (`+rpt` packages). When we revisit it,
the official arm64 trixie `.deb` from https://github.com/savonet/liquidsoap/releases
(v2.4.x) is the thing to test first.
