# CLAUDE.md

Personal lofi player for one person. A Raspberry Pi serves static files with Caddy, and a
vanilla-JS PWA plays them in the browser (iPhone/iPad, Android, Mac). There is no backend,
build step or framework. User-facing docs are in README.md.

## Ground rules

- **Media never goes in git** (the repo is public). `music/`, `backgrounds/`, `album_art/`,
  `ambient/` and `build/` are git-ignored and copied to the Pi with rsync over SSH. Don't commit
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
    → build/video/<scene>/   │                  /ambient/* → /srv/lofi/ambient
  ambient/*.mp3              │
    → build/ambient/*.m4a    │
  web/                     ──┘
```

| Path | Role |
|------|------|
| `web/index.html` | Markup. Layers back to front: `.backdrop`, `.glow`, two `video.bgv`, `.scrim`, `#standby` (zen StandBy desk clock), then `main`: the station button and corner clock/weather/scene badges on top; the record, title, floating toolbar, play button and pill progress bar at the bottom; plus `#toast`, `#postcard`, `#picker` and `#liner` |
| `web/app.js` | The whole player, one ES module (~1100 lines), split into `// --- section ---` blocks |
| `web/styles.css` | Material 3 Expressive look. Colour tokens (`--primary`, `--surface`, `--on-surface`, `--vibe`, …) are set from JS by `applyTonalScheme()`; `--poster` and `--cover` are set per scene/album. One layout breakpoint at 720px (phone portrait) |
| `web/fonts/` | Roboto Flex (variable, latin + latin-ext woff2), self-hosted so the app never calls Google. Declared with `@font-face` at the top of styles.css |
| `web/config.json` | `defaultColor`, `zenAfterSeconds`, `weather` (`false` disables Open-Meteo), `albums.<name>.color` (fallback seed when an album has no art) & optional `moods` (tags for Auto NYC Mood), `scenes.<slug>` (short labels) |
| `web/sw.js` | Service worker. Caches the app shell (including the fonts) only, network first. Never touches `/music/`, `/video/` or `/ambient/` |
| `web/manifest.webmanifest`, `web/icons/` | PWA install. Icons (a vinyl record with a tonearm on a night gradient) come from `scripts/make-icons.py` (pure Python, about 10 s) |
| `config/Caddyfile` | One origin. `file_server browse` returns JSON listings when sent `Accept: application/json` |
| `install.sh` | One-time Pi setup as root: installs Caddy, creates `/srv/lofi/*`, installs the Caddyfile |
| `deploy.sh` | `--setup` runs install.sh over SSH. `--media` syncs music, art and video. Always syncs `web/` |
| `scripts/make-video.sh` | One video → `build/video/<name>/NN.mp4` parts + `poster.jpg` |
| `scripts/make-scenes.sh` | Runs make-video.sh for each video in `backgrounds/` that has no poster yet |
| `scripts/make-ambient.sh` | Encodes each audio file in `ambient/` into a loudness-normalized (-20 LUFS), seamless equal-power crossfaded `.m4a` loop in `build/ambient/` (90 s for `rain`/`vinyl`, 180 s for `cafe`/`city`) |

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

- **theme:** colours come from the album cover. `extractCoverSeed()` draws the cover onto a
  48×48 canvas, bins pixels by hue (weighted by saturation and mid-lightness) and returns a
  `{h, s}` seed, cached per cover in `seedCache`. Albums without art fall back to
  `hexToSeed(config color)`. `applyTonalScheme(seed)` derives every colour token for light
  or dark mode and writes them on `:root`, plus `meta[name=theme-color]`. The theme is
  always automatic NYC sun: light while the sun is up in New York (`isNycDaytime()`
  computes solar elevation for 40.71° N, 74.01° W), dark at night, refreshed every 10 s by
  `tickClock()` so it flips at sunrise and sunset. Canvas reads work because covers are
  same-origin; serving art from elsewhere would taint the canvas and silently drop to the
  fallback colour.
- **library:** `listDir`, `loadLibrary`, `loadScenes`, `parseName`.
- **state:** current `station` (`ALL`, `NYC`, `FAVS`, or album name), a shuffled `queue`,
  `history` (up to 100 entries), `favorites` (Set of track `src` paths) and `current`.
  `store` wraps localStorage under the `lofi.` prefix (`station`, `scene`,
  `muted`, `video`, `favorites`, `sfx`, `ambient`, `ambientOn`, `ambientNycLive`,
  `pauseOnBreak`, `repeatOne`, `lastTrack`) in try/catch. `ensureQueue(min)` tops up `queue`
  for Up Next display without disturbing already-queued tracks.
- **volume:** two audio decks. Each has a `level` (fade position); `fade()` is an
  equal-power (sin/cos) ramp on desktop/Android. There is no in-app volume slider (device
  hardware controls handle volume). `canFade` is false on iOS/iPadOS, detected by user
  agent (iPadOS reports as a Mac with touch points): iOS ignores `volume` but newer
  versions read the set value back, so probing alone is fooled. There it's one deck and no
  crossfade. Mute uses the `muted` property, which iOS honours, so the mute button and M
  work everywhere.
- **audio fx & analyser:** lazy `AudioContext` created on first user gesture. On non-iOS
  (`!isIOS`) and when not reduced-motion, `ensureAnalyser()` routes both audio decks through
  a same-origin `AnalyserNode` (`fftSize = 128`) so `sampleBass()` feeds real low-end energy
  into the `#vinyl-glow` halo. On iOS/iPadOS we intentionally skip
  `createMediaElementSource()` so Safari doesn't kill lock-screen/background audio when
  suspending the `AudioContext`, using a subtle rhythmic fallback envelope instead. Optional
  synthesized `playNeedleDrop()` and `playFavChime()` SFX (`lofi.sfx`, off by default,
  toggled via `X` or the sticky `#sfx-toggle` switch at the bottom of `#picker`) stay silent
  when muted, only fire on manual play/skip/favorite (never on automatic end-of-track
  crossfades), and never touch `<audio>`.
- **crossfade morph:** `showActivity(label, autoHideMs)` drives `#xfade-pill` with an M3E
  shape-morphing SVG while a track crossfade (`CROSSFADE_S`) or slow load (>350 ms) is in
  flight. `hideActivity()` clears both timers so nothing runs at idle or when paused.
- **player:** `start(track, {crossfade, record})` loads the incoming deck. History and UI
  update (`commit()`) only after `play()` succeeds. The `busy` flag guards against
  overlapping transitions. Call `advance()`, not `start(nextTrack())`, so a skip during a
  transition doesn't drop a track. The crossfade starts `CROSSFADE_S` (4 s) before the end.
  single-track **Repeat one** (`repeatOne`, `lofi.repeatOne`, toggled via `R`, `#liner-repeat`, or `#repeat-badge`) skips the 4 s crossfade and loops the current track cleanly on `ended`.
  Errors retry with backoff (`onTrackError`).
- **progress & halo:** the progress bar (`#prog-track`) is an M3 Expressive segmented pill
  slider (`drawProgress()` sets CSS `--p` and `data-at`) with inline `00:00` timestamps and
  a transparent native `<input type=range id=seek>` on top for touch and keyboard. A
  lightweight `haloLoop()` runs via requestAnimationFrame only while playing, visible, and
  not reduced-motion to drive `#vinyl-glow` from `sampleBass()`; `stopHaloLoop()` cancels
  it immediately on pause or tab hide and clears the inline styles. Don't add an always-on
  rAF loop; a paused iPad left on a stand must use ~0 CPU. The tonearm angle follows
  progress (`updateTonearm()`).
- **now playing:** `showTrack()` sets the title, "Artist · Album" when shuffling
  everything, the cover and colours (`showCover()` → theme), the record's drop-in
  animation, and Media Session metadata (cover first, then the scene poster). The record
  spins with a CSS animation (`.vinyl-disc`, paused by `body.paused`), not JS.
- **favorites, vinyl gestures & liner:** `toggleFavorite()` (clickable `#fav-btn` beside the
  title, double-tap vinyl, `L`, liner hero button, or inline `.liner-row-fav` buttons on Up
  Next / Recent rows) saves track `src` paths in `lofi.favorites`, pops M3E shape burst particles
  (skipped on reduced motion), lights `#vinyl-fav-pip`, and exposes a `Favorites` station
  (`FAVS`) in the picker and `S` cycle whenever non-empty. Pointer drag on `#vinyl-stage`
  swipes left/right to skip/prev (guarded against `hud-soft` and `swallowClickUntil`), while
  a single tap or clicking `#now` (`Q`) opens `<dialog id="liner">` with a CSS-spinning disc,
  clickable `#liner-album` station jump, Favorite toggle, Repeat one + Reshuffle controls, and **Up Next** / **Recent** track lists. `attachSheetSwipe()` adds native
  swipe-down-to-dismiss touch gestures to all 5 mobile bottom sheets at `≤720px`.
- **nyc weather & mood:** `fetchNycWeather()` queries Open-Meteo (Manhattan 40.7128° N,
  74.0060° W, Celsius, every 15 min when visible) unless `config.weather === false`, to
  display `#weather-badge` (`NYC · 7°C 🌧`) and inform **Auto NYC Mood** (`NYC` station).
  Offline or disabled weather leaves `#weather-badge` hidden with zero console noise and
  falls back to Manhattan local daypart (`nycDaypart()`). `tickClock()` resets `queue` and
  refreshes scenes whenever the NYC daypart changes so Auto NYC Mood transitions promptly at
  5:00, 12:00, 17:00 and 22:00. `nycMoodAlbums()` scores albums by weather + daypart
  (`config.albums.<name>.moods` or keyword defaults), and `nycMoodScenes()` filters scenes
  to match live Manhattan conditions when `station === NYC` and `sceneChoice === AUTO`.
- **stations:** the station button opens the `<dialog id="picker">` sheet (a popover on
  desktop, a bottom sheet at ≤720px). It lists `Shuffle everything`, `Auto NYC Mood`,
  `Favorites` (when non-empty), individual albums, plus scenes when there's more than one.
  `cycleStation()` (S key) steps through stations without the sheet. The scene badge under
  the clock shows the current part's scene.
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
  - Tapping `#scene-badge` (or pressing `C`) runs `driftScene()` to jump straight to a
    different scene in the current pool (or another part when pinned), firing the postcard.
  - Whenever `swapTo()` crossfades into a different NYC scene while video is active (not on
    initial boot or same-scene parts), `showPostcard()` springs `#postcard` (`"Drifting to…"`)
    down for 3.2 s.
- **soften hud (zen) & standby clock:** after `zenAfterSeconds` (7) of no input while playing,
  `enterSoften()` adds `body.hud-soft`: all of `main` fades to 20% opacity, `.clock-corner`
  hides, `#standby` (oversized `Roboto Flex` desk clock, date `#standby-date`, weather/scene
  caption `#standby-meta` with Manhattan local time when away from `America/New_York`, M3E
  timer bar `#standby-timer`, and brief 3.8 s track-change reveal `#standby-track`) springs in
  centered over the NYC sky, the scrim lightens and the cursor hides. Any pointer, touch,
  wheel or key input calls `wake()`.
  A tap on the faded HUD only wakes it: `main` has `pointer-events: none` while faded
  (mouse), and the pointerdown/touchstart that wakes it sets `swallowClickUntil` so a
  capture-phase listener drops the click that follows (touch screens send that click after
  the HUD is back). The controls respond from the next tap. Keys still act straight away. The
  keydown handler must not call `wake()` before the Z key, or Z could never leave zen.
- **ambient mixer:** four layers (`rain`, `vinyl`, `city`, `cafe`) controlled via
  `<dialog id="ambient-dialog">` (`A` key) with a master on/off switch (`#ambient-power` /
  `Shift+A`, stored in `lofi.ambientOn`, preserving slider levels), 1-tap presets (*Rainy
  Night*, *Coffee Shop*, *NYC Late*, and dynamic *NYC Live* via `lofi.ambientNycLive` which auto-reblends with Manhattan weather and daypart) and levels stored in `lofi.ambient`. `loadAmbientFiles()` checks `/ambient/`
  for real loops (`build/ambient/*.m4a` from `scripts/make-ambient.sh`); each layer is
  lazily fetched & decoded into a gapless `AudioBufferSourceNode` → per-layer `GainNode` →
  `ambientMaster` (`GainNode`) the first time its slider moves above `0` (independent slider
  mixing works on iOS/iPadOS too, without touching `<audio>`). If a layer has no file on the
  Pi, `buildSynthAmbientBuffer()` generates a seamless 4 s Web Audio buffer fallback. Zero
  audio nodes run when all sliders are `0`, muted, or paused.
- **focus & sleep timer:** 2-tab popover `<dialog id="timer-dialog">` (`T` key). Both
  timers compute remaining time against wall-clock deadlines (`focusEndsAt`, `sleepEndsAt`,
  re-synced on `visibilitychange`) so browser background throttling never slows them down.
  **Focus** (Pomodoro, preserving the user's chosen work duration across breaks, tracking 4-session dots with an automatic 15 m long break on the 4th, optional `lofi.pauseOnBreak`, and `+5m` extend) draws
  `#fab-ring` around the Play FAB (stepped without continuous CSS transitions so paused CPU
  stays ~2 ms/s), requests optional `navigator.wakeLock` while active, and plays a two-tone
  harmonic `playFocusChime()` on completion. **Sleep** supports `+5m` extend (cancelling any in-progress fade/dim if extended past the 2 m window), smoothly ramps `sleepScale` (music on
  non-iOS + ambient everywhere) and `--sleep-dim` over the final 2 minutes, stops ambient
  layers immediately while silent so there's no end blip, then pauses playback cleanly. A
  single 1 s `timerInterval` runs only while Focus or Sleep is active (0 idle timers
  otherwise).
- **toast / shortcuts / boot:** keys are Space, N/→, P/←, R, S, C, L, Q, A, ⇧A, T, M, X, V, F, Z and ?
  (`?` opens `<dialog id="shortcuts-dialog">`; keep it, README and this list in sync).
  Media Session binds `play`, `pause`, `nexttrack`, `previoustrack` and `seekto` (omitting
  `seekbackward`/`seekforward` so iOS keeps Previous/Next track buttons on the lock screen)
  and syncs lock-screen progress via `syncMediaPosition()`. `boot()` applies the
  default colours, then loads config, library, scenes and ambient listings in parallel,
  falls back to `ALL`/`AUTO` if a saved choice no longer exists, restores `lofi.lastTrack`
  into the paused UI without pre-downloading audio, and retries every 5 s if
  the Pi is unreachable.

## Working on it

- Run locally with Caddy on :8787 (README, "Running it locally"). Album art only exists on
  the Pi.
- There's no test suite. Verify changes by driving headless Chrome over the DevTools
  protocol with a small Node script (`--headless=new --remote-debugging-port=…
  --autoplay-policy=no-user-gesture-required`), evaluating state and taking screenshots.
  You can also point it at `http://<pi>.local/` after a deploy. To test part swaps, seek a
  `.bgv` close to its end.
- After changing anything in the app shell (including the file list or fonts in `sw.js`),
  bump `CACHE` (`lofi-shell-vN`) so installed copies pick it up.
- Check idle cost when touching animation: with the player paused, Chrome's
  `Performance.getMetrics` TaskDuration should grow by only a few ms per second, and
  `#vinyl-glow` should see no style changes.
- Keep all app assets, fonts, music, art and video on the Pi's origin (no CDNs, web fonts
  or analytics). The single optional external request is Open-Meteo for live Manhattan
  weather (`fetchNycWeather()`), which fails silently offline and can be disabled with
  `"weather": false` in `web/config.json`.
- Changing `config/Caddyfile` only reaches the Pi through `./deploy.sh --setup` (sudo).
- Pi software: Raspberry Pi OS trixie, Caddy 2.6.2 from Debian. Services that start at
  boot: caddy, avahi-daemon (`.local` name), NetworkManager, ssh.

## Not built yet

These are ideas the user wants. Confirm with them before starting any of them.

- Remote access over HTTPS with Tailscale, in front of Caddy.
- The Pi playing music itself at boot through its headphone jack or HDMI (offered, not
  requested).
- **Radio mode** (parked): a continuous Liquidsoap → Icecast stream. Debian's liquidsoap
  2.3.2 segfaults on Raspberry Pi OS trixie because it clashes with the Pi's `+rpt` ffmpeg
  libraries. Test the upstream arm64 trixie `.deb` (v2.4.x) from
  github.com/savonet/liquidsoap/releases first.
