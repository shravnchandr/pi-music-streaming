# Lofi

A personal lofi player. A Raspberry Pi 4 serves your music and a looping background
video, and a small web app plays them: shuffle by album, crossfades, lock-screen controls,
installable to your home screen.

```
Mac (source of truth)                    Raspberry Pi (lofi-streamer)
  music/            ──┐                    Caddy :80
  backgrounds/*.mp4   │ deploy.sh --media    /          → /srv/lofi/web    (this repo's web/)
    └ make-video.sh   ├──── rsync/SSH ────►  /music/*   → /srv/lofi/music  (+ JSON listings)
      → build/video/  │                      /video/*   → /srv/lofi/video
  web/              ──┘ deploy.sh
```

Music, videos and `build/` never go in git. They're copied straight from your Mac to the Pi.

## First-time setup

On the Mac:

```sh
cp .env.example .env              # set PI_HOST=<user>@<pi-hostname>.local
ssh-copy-id <user>@<pi>.local     # key login, once
./deploy.sh --setup               # installs Caddy on the Pi (asks for your sudo password)
scripts/make-video.sh "backgrounds/<video>.mp4"   # -> build/video/bg.mp4 + poster.jpg
./deploy.sh --media               # copies web app, music and video
```

Open `http://<pi-hostname>.local/` and press play.

## Everyday use

| Task | Command |
|------|---------|
| Changed the web app | `./deploy.sh` |
| Added/removed music | drop files in `music/<Album>/`, then `./deploy.sh --media` |
| New background video | `scripts/make-video.sh <file> [start_s] [loop_s]`, then `./deploy.sh --media` |
| Regenerate app icons | `scripts/make-icons.py` |

Each folder under `music/` shows up as an album in the player. Filenames like
`Title - Artist (128k).mp3` are shown as title and artist.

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
- The background video pauses whenever the page isn't visible, to save battery and data,
  and can be turned off in the player. It's off by default if your device asks for reduced motion.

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
