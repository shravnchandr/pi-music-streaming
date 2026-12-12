# Lofi Station

A personal, context-aware lofi radio station for a Raspberry Pi 4: time-of-day moods,
a rain layer that follows real local weather, and a PWA player with an ambient mixer
and focus timer. Full build spec: [`ins.md`](ins.md).

## Status

| Phase | Scope | State |
|-------|-------|-------|
| 1 | Icecast + Liquidsoap stream on LAN | config written, not yet deployed |
| 2 | Time-of-day moods | – |
| 3 | Caddy + Tailscale remote access | – |
| 4 | Weather brain (controller) | – |
| 5 | PWA player | – |
| 6 | Hardening & ops | – |

## Layout

```
config/            station.toml, icecast.xml.template, Caddyfile, liquidsoap/station.liq
controller/        FastAPI mood controller (Phase 4)
web/               PWA player (Phase 5)
systemd/           service units
tests/             pytest
install.sh         idempotent installer (run on the Pi)
```

On the Pi, `install.sh` deploys to:

| Path | What |
|------|------|
| `/etc/lofi-station/lofi.env` | secrets (copied from repo `.env`, mode 640) |
| `/etc/lofi-station/station.liq` | Liquidsoap script |
| `/etc/icecast2/icecast.xml` | rendered from template (stock config backed up to `.orig`) |
| `/srv/lofi/music/{morning,day,evening,night,fallback}/` | music |
| `/srv/lofi/ambience/` | server-side ambience loops |

## Setup (fresh Pi)

1. Flash Raspberry Pi OS Lite 64-bit, enable SSH, boot, `sudo apt update && sudo apt full-upgrade`.
2. `git clone <this repo> ~/lofi-station && cd ~/lofi-station`
3. `sudo ./install.sh`
   - Checks OS/arch/disk, installs Icecast2 + Liquidsoap, and stops if Liquidsoap is older than 2.2.
   - Creates `.env` with random passwords on first run (never committed).
   - Creates the `lofi` system user and `/srv/lofi` tree, and generates test tones if there's no music yet.
4. Listen from another device on the LAN: `http://<pi-ip>:8000/lofi` (VLC → Open Network Stream).

Re-run `sudo ./install.sh` after any config change; it's safe to re-run.

## Adding music

Copy files into the mood folders, e.g. `scp *.mp3 pi@<pi>:/srv/lofi/music/day/`.
Playlists reload automatically. Your login user is added to the `lofi` group (log out and
back in once). **Only add music you're licensed to stream, and record it in `CREDITS.md`.**

## Operations

```sh
systemctl status lofi-liquidsoap icecast2
journalctl -u lofi-liquidsoap -f
curl -I http://localhost:8000/lofi
```
