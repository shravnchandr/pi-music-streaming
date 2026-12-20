# Lofi

A personal lofi player. A Raspberry Pi serves your music and background videos over your
home network, and a small web app plays them on any phone, tablet or laptop.

- Shuffle everything, pick an album, or use **Auto NYC Mood** (matches Manhattan's live weather and time of day)
- Walking-tour videos in the background, cut into ~12 minute parts and shuffled across scenes with "Drifting to…" scene postcards
- A spinning record with the album art, and colours taken from each album cover
- Automatic light/dark theme following New York sunrise and sunset, plus live Manhattan weather (°C)
- Ambient mixer (Rain, Vinyl Crackle, NYC Hum, Café) with 1-tap presets including **NYC Live** (matches Manhattan weather & time of day), using seamless loops from `ambient/` with built-in Web Audio synthesis fallback
- Focus (Pomodoro) & Sleep timer with a progress ring around Play, 4-session counter with 15-minute long breaks, optional pause-on-break, `+5m` quick-extend, gentle chimes, and 2-minute sleep fade/dim
- Lock-screen controls, keyboard shortcuts, and a zen mode with a large StandBy desk clock over the NYC sky
- Installable to your home screen
- The Pi starts serving on its own when it's plugged in

Music, videos and album art never go in git. They're copied straight from your Mac to the Pi.

## Setup

You need a Raspberry Pi running Raspberry Pi OS on your network, and on the Mac
`brew install ffmpeg`.

```sh
cp .env.example .env              # set PI_HOST=<user>@<pi-hostname>.local
ssh-copy-id <user>@<pi>.local     # key login, once
./deploy.sh --setup               # installs Caddy on the Pi (asks for your sudo password)
scripts/make-scenes.sh            # encodes the videos in backgrounds/
scripts/make-ambient.sh           # encodes seamless 3-min loops from ambient/ (optional)
./deploy.sh --media               # copies the web app, music, album art, video and ambient loops
```

Open `http://<pi-hostname>.local/` and press play.

## Adding things

| What | Where | Then |
|------|-------|------|
| Music | `music/<Album>/Title - Artist.mp3` | `./deploy.sh --media` |
| Album art | `album_art/<Album>.jpg`, named like the music folder | `./deploy.sh --media` |
| Background videos | `backgrounds/` | `scripts/make-scenes.sh`, then `./deploy.sh --media` |
| Ambient loops (`rain`, `vinyl`, `city`, `cafe`) | `ambient/` | `scripts/make-ambient.sh`, then `./deploy.sh --media` (run `./deploy.sh --setup` once to enable `/ambient/`) |
| Fallback album colours (for albums without art), short scene names, zen delay | `web/config.json` | `./deploy.sh` |
| Changes to the web app | `web/` | `./deploy.sh` |

Each folder in `music/` becomes a station. Each video becomes a scene. By default the
background shuffles parts across all scenes. You can pin one scene from the station menu.

To re-encode one video with different settings:
`scripts/make-video.sh <file> <scene-name> [part_minutes=12] [trim_seconds=30]`.
To redo a scene, delete `build/video/<scene>/` and run `scripts/make-scenes.sh` again.

## Using the player

| Key | Action |
|-----|--------|
| Space | Play / pause |
| N or → | Next track |
| P or ← | Previous track (restarts the track if more than 3 s in) |
| R | Repeat one track on / off |
| S | Next station |
| C | Drift to another NYC scene |
| L | Favorite / unfavorite current track |
| Q | Liner note, Up Next & Recent queue |
| A | Ambient mixer |
| ⇧A | Ambient sound on / off (keeps slider levels) |
| T | Focus &amp; Sleep timer |
| M | Mute |
| X | Vinyl needle-drop &amp; UI sounds on / off |
| V | Video on / off |
| F | Fullscreen |
| Z | Zen mode |
| ? | Show shortcuts |

Tap the station name to choose a station (including **Auto NYC Mood**), pin a scene, or toggle optional vinyl needle-drop
and favorite sound effects (off by default, or press **X**). Tap the scene badge under the
clock (or press **C**) to drift straight into a different NYC scene. Swipe the record left or right
to skip tracks, tap the heart beside the title (or double-tap the record, or press **L**) to save a favorite (which unlocks a **Favorites** station), or
tap the record or track title to see Up Next (with a **Reshuffle** button and **Repeat one** toggle; tap the album badge to jump straight into that album's station) and recently played tracks (with inline heart buttons; swipe down to dismiss bottom sheets on phones). The player remembers your last track across reloads. While music plays,
the controls fade to a faint outline after 7 seconds without input and a large **StandBy**
desk clock with the date, NYC weather (plus Manhattan local time when away from NYC), active
timer, and brief new-track reveals appears over the NYC sky (zen mode); move the mouse, tap or press a key to bring
the corner clock and controls back. The delay is `zenAfterSeconds` in `web/config.json`.
When the background crossfades into a new NYC scene, a brief **"Drifting to…"** postcard
pill announces it. Live Manhattan weather (°C) comes from Open-Meteo, stays hidden cleanly
when offline, and can be turned off completely by setting `"weather": false` in
`web/config.json`.

- **iPhone/iPad:** iOS doesn't let web pages set `<audio>` volume, so tracks change with a
  short gap instead of a crossfade (mute still works), and the Sleep timer fades the
  ambient layers and dims the scene over the final 2 minutes before pausing the music
  (rather than fading the music volume). Playback continues with the screen locked.
- **Android and desktop:** 4-second crossfades.
- **Data:** video streams at about 580 MB per hour. With Data Saver on, the player loops a
  single part. Video pauses when the page isn't visible, and nothing downloads while it's
  off.
- **Reduced motion:** if your device asks for it, the video starts off and the record and
  halo stay still.
- **Offline:** the app itself (page, font, icons) is cached, so it opens without the Pi.
  Music and video still need the Pi.

## Running it locally

```sh
brew install caddy
sed -e 's#:80 {#:8787 {#' -e "s#/srv/lofi/music#$PWD/music#" \
    -e "s#/srv/lofi/video#$PWD/build/video#" -e "s#/srv/lofi/ambient#$PWD/build/ambient#" \
    -e "s#/srv/lofi/web#$PWD/web#" \
    config/Caddyfile > /tmp/Caddyfile.local
caddy run --adapter caddyfile --config /tmp/Caddyfile.local   # http://localhost:8787
```

Album art only appears after it's been deployed to the Pi.
