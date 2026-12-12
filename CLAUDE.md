# CLAUDE.md

Personal lofi player for one person. A Raspberry Pi serves static files with Caddy, and a
vanilla-JS PWA plays them in the browser (iPhone/iPad, Android, Mac). There is no backend,
build step or framework. User-facing docs are in README.md.

## Ground rules

- **Media never goes in git** (the repo is public). `music/`, `backgrounds/`, `album_art/`
  and `build/` are git-ignored and copied to the Pi with rsync over SSH. Don't commit
  `.env`, and keep personal details (usernames, hostnames, IPs) out of tracked files.
- **Commit in small, logical pieces** as work progresses, not one big commit at the end.
- `sudo` on the Pi needs a password. Ask the user to run sudo steps themselves
  (`! ssh -t $PI_HOST sudo …`). Everything under `/srv/lofi` is owned by the SSH user, so
  deploys don't need sudo.
- The Mac is the source of truth. Encoding (ffmpeg) and image resizing (`sips`) happen on
  the Mac, never on the Pi.

## Layout

```
Mac                                         Pi (Raspberry Pi OS trixie, arm64)
  music/<Album>/*.mp3      ──┐                Caddy :80 (enabled at boot)
  album_art/<Album>.jpg      │  deploy.sh       /          → /srv/lofi/web
    → build/art/ (600px)     ├── rsync/SSH ──►  /music/*   → /srv/lofi/music  (+ cover.jpg)
  backgrounds/*.mp4          │                  /video/*   → /srv/lofi/video
    → build/video/<scene>/   │
  web/                     ──┘
```

| Path | Role |
|------|------|
| `web/index.html` | Markup. Layers back to front: `.backdrop`, `.glow`, two `video.bgv`, `.scrim`, then `main` (HUD) |
| `web/app.js` | The whole player, one ES module (~800 lines), split into `// --- section ---` blocks |
| `web/styles.css` | Glass UI. CSS variables `--vibe` (album colour, registered with `@property`), `--poster`, `--cover` |
| `web/config.json` | `defaultColor`, `zenAfterSeconds`, `albums.<name>.color`, `scenes.<slug>` (short labels) |
| `web/sw.js` | Service worker. Caches the app shell only, network first. Never touches `/music/` or `/video/` |
| `web/manifest.webmanifest`, `web/icons/` | PWA install. Icons come from `scripts/make-icons.py` (pure Python) |
| `config/Caddyfile` | One origin. `file_server browse` returns JSON listings when sent `Accept: application/json` |
| `install.sh` | One-time Pi setup as root: installs Caddy, creates `/srv/lofi/*`, installs the Caddyfile |
| `deploy.sh` | `--setup` runs install.sh over SSH. `--media` syncs music, art and video. Always syncs `web/` |
| `scripts/make-video.sh` | One video → `build/video/<name>/NN.mp4` parts + `poster.jpg` |
| `scripts/make-scenes.sh` | Runs make-video.sh for each video in `backgrounds/` that has no poster yet |

## How the pieces fit

**Library discovery.** There's no manifest file. `listDir()` fetches Caddy's JSON directory
listings. Each folder in `/music/` is an album or station. Filenames are parsed by
`parseName()`: strip `(128k)` and `- Topic`, then split `Title - Artist` on the first
` - `. A `cover.jpg` in an album folder is its art.

**Scenes.** Each folder in `/video/` is a scene: `NN.mp4` parts plus `poster.jpg`.
make-video.sh writes the poster *last*, and `loadScenes()` ignores folders without one, so
deploying while an encode is still running is safe. A loose `<name>.mp4` is still accepted
as a single looping scene. Labels are the title-cased slug unless `config.scenes` overrides
them.

**Encoding.** Parts are 720p30, H.264 CRF 28, no audio, faststart. The video is split
evenly (count = round(length / 12 min)) using the segment muxer with forced keyframes, and
30 s are trimmed from each end. That's about 3.4× real time on the Mac and about 580 MB per
hour of video.

**Album art deploy.** `deploy.sh --media` resizes `album_art/<Album>.jpg` to 600px in
`build/art/<Album>/cover.jpg` and rsyncs it into `/srv/lofi/music/<Album>/`. The music
rsync uses `--exclude cover.jpg` so its `--delete` doesn't remove the art.

### app.js sections

- **library:** `listDir`, `loadLibrary`, `loadScenes`, `parseName`.
- **state:** current `station` (or `ALL`), a shuffled `queue`, `history` (up to 100 entries)
  and `current`. `store` wraps localStorage under the `lofi.` prefix (`station`, `scene`,
  `volume`, `muted`, `video`) in try/catch.
- **volume:** two audio decks. Each has a `level` (fade position), and the effective
  volume is `level × master`. `fade()` is an equal-power (sin/cos) ramp. `canFade` checks
  whether `volume` can be set. On iOS it can't, so there's one deck, no crossfade and no
  slider.
- **player:** `start(track, {crossfade, record})` loads the incoming deck. History and UI
  update (`commit()`) only after `play()` succeeds. The `busy` flag guards against
  overlapping transitions. Call `advance()`, not `start(nextTrack())`, so a skip during a
  transition doesn't drop a track. The crossfade starts `CROSSFADE_S` (4 s) before the end.
  Errors retry with backoff (`onTrackError`).
- **now playing:** `showTrack()` sets the title, "Artist · Album" when shuffling
  everything, `--vibe`, the cover (`showCover`) and Media Session metadata (cover first,
  then the scene poster).
- **stations:** the `<dialog id="picker">` sheet. It's a popover on desktop and a bottom
  sheet at ≤600px. It lists stations, plus scenes when there's more than one.
- **scenes (background video):** two `video.bgv` screens crossfade over `PART_FADE_S`
  (1.5 s). The rules here are easy to break:
  - Nothing loads while video is off or the tab is hidden (`videoActive()`). A scene change
    made then sets `needsSwap`, and `applyVideo()` performs it later.
  - The spare screen stays empty until `PRELOAD_S` (30 s) before the current part ends.
    After a swap the old screen is `unload()`ed.
  - `swapTo()` sets `swapping`. A swap asked for while one is starting is kept in
    `pendingSrc` and runs afterwards. `applyVideo()` returns early while `swapping`. If it
    paused screens mid-swap, the result would be a frozen frame.
  - `nextPart()` is a Fisher–Yates shuffle over the pool (one pinned scene or all of them)
    and avoids repeating the visible part.
  - Data Saver (`navigator.connection.saveData`) or a single-part pool means loop one part.
- **zen:** after `zenAfterSeconds` of no input while playing, `body.zen` hides the HUD and
  shows a clock with the track title. Any input wakes it. The keydown handler must not
  call `wake()` before the Z key, or Z could never leave zen.
- **toast / shortcuts / boot:** `boot()` loads config, library and scenes in parallel,
  falls back to `ALL`/`AUTO` if a saved choice no longer exists, and retries every 5 s if
  the Pi is unreachable.

## Working on it

- Run locally with Caddy on :8787 (README, "Running it locally"). Album art only exists on
  the Pi.
- There's no test suite. Verify changes by driving headless Chrome over the DevTools
  protocol with a small Node script (`--headless=new --remote-debugging-port=…
  --autoplay-policy=no-user-gesture-required`), evaluating state and taking screenshots.
  You can also point it at `http://<pi>.local/` after a deploy. To test part swaps, seek a
  `.bgv` close to its end.
- After changing the app-shell file list in `sw.js`, bump `CACHE` (`lofi-shell-vN`).
- Changing `config/Caddyfile` only reaches the Pi through `./deploy.sh --setup` (sudo).
- Pi software: Raspberry Pi OS trixie, Caddy 2.6.2 from Debian. Services that start at
  boot: caddy, avahi-daemon (`.local` name), NetworkManager, ssh.

## Not built yet

These are ideas the user wants. Confirm with them before starting any of them.

- Remote access over HTTPS with Tailscale, in front of Caddy.
- Time-of-day moods: favour certain albums by time of day.
- Weather-aware rain: Open-Meteo on the client, perhaps favouring the rain, thunderstorm
  and snow scenes.
- Focus timer: Pomodoro with soft chimes.
- Ambient mixer: rain, café and tape-hiss layers.
- The Pi playing music itself at boot through its headphone jack or HDMI (offered, not
  requested).
- **Radio mode** (parked): a continuous Liquidsoap → Icecast stream. Debian's liquidsoap
  2.3.2 segfaults on Raspberry Pi OS trixie because it clashes with the Pi's `+rpt` ffmpeg
  libraries. Test the upstream arm64 trixie `.deb` (v2.4.x) from
  github.com/savonet/liquidsoap/releases first.
