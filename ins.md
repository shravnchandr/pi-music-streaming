# Lofi Station: Build Spec for Claude Code

## 0. How to use this document

You (Claude Code) are building a personal, context-aware lofi internet radio station on a **Raspberry Pi 4**. Work **phase by phase** (Section 6). Each phase must end in a working, testable state before moving on. At the end of each phase:

1. Run the acceptance checks for that phase.
2. Summarize what was done and what the user should test by hand (e.g. "open this URL on your phone").
3. Wait for the user's go-ahead before starting the next phase.

**Ground rules**
- Verify tool versions and syntax on the actual machine (especially Liquidsoap, whose syntax changes between major versions). Don't assume; check `liquidsoap --version` and consult the matching docs.
- Ask the user before anything destructive or hard to undo: deleting files, changing router/firewall settings, exposing anything to the public internet, or overwriting existing configs.
- Never hardcode secrets in committed files. Use a `.env` file (git-ignored) and provide `.env.example`.
- Prefer simple, boring, well-documented tools. This runs 24/7 on a small machine.
- Keep everything in one git repo so the setup is reproducible.

---

## 1. Product vision

A lofi radio station that **reacts to the listener's real world**, with less friction than a YouTube livestream.

Differentiators vs. YouTube lofi streams:
- **Weather-aware:** when it's actually raining locally, a soft rain layer fades into the stream. Snow → warmer, muffled selection. Clear night → mellow set, optional crickets.
- **Time-of-day moods:** morning / day / evening / night playlists with smooth crossfades between them.
- **Focus mode:** built-in Pomodoro timer in the player, with gentle audio cues (no separate app).
- **Ambient mixer:** per-listener sliders (rain, café, fireplace, tape hiss) mixed client-side, so each listener customizes their own sound without affecting others.
- **Listening together:** shows how many people are tuned in ("3 listening"). No chat.
- **Low friction:** installable PWA, one big play button, starts instantly, audio only (low data/battery), lock-screen controls via Media Session API, background playback. A plain stream URL also works in VLC / radio apps.

---

## 2. Architecture

```
                    ┌─────────────────── Raspberry Pi 4 ───────────────────┐
                    │                                                      │
 Open-Meteo API ◄───┤  mood-controller (Python/FastAPI)                    │
 (weather, no key)  │    - polls weather every 10 min                      │
                    │    - computes mood + rain level                      │
                    │    - pushes vars to Liquidsoap (telnet / harbor)     │
                    │    - /api/now, /api/listeners, /api/mood             │
                    │            │                                         │
                    │            ▼                                         │
                    │  Liquidsoap (audio engine)                           │
                    │    - mood playlists + crossfade                      │
                    │    - rain layer w/ smoothed volume                   │
                    │    - normalization, fallback silence-safe source     │
                    │            │ (source protocol)                       │
                    │            ▼                                         │
                    │  Icecast2 (bound to 127.0.0.1)                       │
                    │            │                                         │
                    │            ▼                                         │
                    │  Caddy (reverse proxy, single origin)                │
                    │    /          → PWA static files                     │
                    │    /stream    → Icecast mount                        │
                    │    /api/*     → mood-controller                      │
                    └────────────┬─────────────────────────────────────────┘
                                 │
                 Tailscale (default, private)  or  Cloudflare Tunnel (optional, public)
                                 │
                         Phone / laptop browser (PWA)
```

Key decisions:
- **Single origin via Caddy** avoids CORS and mixed-content problems.
- **Icecast and the controller listen on localhost only.** Only Caddy is reachable, and only through Tailscale (or a tunnel).
- **Ambient mixer is client-side** (Web Audio / extra `<audio>` elements), so the server stream stays one shared stream.
- **Focus timer is client-side** (each listener has their own).

---

## 3. Target environment

- Raspberry Pi 4 (2 GB+ RAM), current **Raspberry Pi OS Lite 64-bit**.
- Headless, accessed via SSH.
- Music stored locally on SD card or (preferred) USB SSD/drive.
- Before starting, check: OS version, architecture (`uname -m` should be `aarch64`), free disk space, whether Docker is installed (do **not** require Docker; native systemd services are preferred for simplicity and low overhead).

---

## 4. Repository layout

```
lofi-station/
├── README.md                 # setup, operations, troubleshooting
├── CREDITS.md                # track credits / licenses (required for CC music)
├── .env.example
├── .gitignore                # ignore .env, music/, ambience/ binaries, venv
├── install.sh                # idempotent installer (safe to re-run)
├── config/
│   ├── station.toml          # lat/lon, timezone, mood schedule, volumes
│   ├── icecast.xml.template
│   ├── Caddyfile
│   └── liquidsoap/
│       └── station.liq
├── controller/
│   ├── pyproject.toml / requirements.txt
│   └── app/
│       ├── main.py           # FastAPI app
│       ├── weather.py        # Open-Meteo client + mapping
│       ├── mood.py           # mood decision logic (pure functions, tested)
│       └── liquidsoap.py     # client to set Liquidsoap variables
├── web/
│   ├── index.html
│   ├── app.js
│   ├── styles.css
│   ├── manifest.webmanifest
│   ├── sw.js
│   ├── icons/
│   └── ambience/             # small looped ogg/mp3 files for client mixer
├── systemd/
│   ├── lofi-liquidsoap.service
│   └── lofi-controller.service
└── tests/
    └── test_mood.py
```

Media directories (outside the repo):

```
/srv/lofi/music/morning/
/srv/lofi/music/day/
/srv/lofi/music/evening/
/srv/lofi/music/night/
/srv/lofi/music/fallback/     # used if a mood folder is empty
/srv/lofi/ambience/rain.ogg   # server-side rain layer (seamless loop)
```

Create these with correct ownership. Put a `README.txt` in each explaining what goes there.

---

## 5. Configuration (`config/station.toml`)

```toml
[location]
latitude  = 0.0        # user fills in
longitude = 0.0
timezone  = "America/Vancouver"

[schedule]             # local time, 24h; start of each mood
morning = "06:00"
day     = "10:00"
evening = "18:00"
night   = "22:00"

[weather]
poll_minutes = 10
rain_volume_max = 0.35     # 0..1 relative to music
rain_fade_seconds = 20

[stream]
mount = "/lofi"
bitrate_kbps = 128         # MP3; consider also an Opus mount later
name = "Lofi Station"
```

Secrets in `.env`: Icecast source/admin/relay passwords, Liquidsoap telnet/harbor password if used.

---

## 6. Phases

### Phase 1: Basic stream on the local network

Tasks:
- Install Icecast2 and Liquidsoap. Check the Liquidsoap version from apt; if it's older than 2.2, find an official arm64 package or document the trade-off and ask the user.
- Generate strong random Icecast passwords into `.env`; render `icecast.xml` from the template. Bind Icecast to `127.0.0.1:8000` (temporarily also LAN for testing, then lock down in Phase 3).
- Write `station.liq` v1:
  - One playlist from `/srv/lofi/music/day` (random, reload on folder change).
  - Fallback to `/srv/lofi/music/fallback`, then to silence-safe `blank()` so the stream never dies.
  - Crossfade between tracks (~4–6 s).
  - Loudness normalization so tracks sit at a consistent level.
  - Output MP3 to Icecast with stream name/description and track metadata.
- systemd unit `lofi-liquidsoap.service` with `Restart=always`, running as a dedicated non-root user.
- Put 2–3 test tracks in the folder (ask the user to provide them, or generate a short test tone if none exist yet).

Acceptance:
- `curl -I http://localhost:8000/lofi` returns 200 with an audio content type.
- Stream plays in VLC from another device on the LAN.
- Rebooting the Pi brings the stream back automatically.
- Deleting all files from the playlist folder doesn't crash the stream (fallback works).

### Phase 2: Time-of-day moods

Tasks:
- Four playlists (morning/day/evening/night) chosen by local time per `station.toml`.
- Mood switches happen at track boundaries or with a long crossfade, never a hard cut.
- Expose a variable/command in Liquidsoap so the mood can also be **forced** externally (needed in Phase 4). Use Liquidsoap's interactive variables or telnet server, whichever is idiomatic for the installed version. Protect it with a password and bind to localhost.
- Empty mood folder → fall back to `day`, then `fallback`.

Acceptance:
- Temporarily setting the schedule to switch in 2 minutes causes a smooth mood change.
- Forcing a mood via the control interface works and logs the change.

### Phase 3: Remote access

Tasks:
- Install **Caddy**. Serve a placeholder page at `/`, proxy `/stream` → Icecast mount, `/api/*` → controller (stub for now).
- Ensure streaming through the proxy isn't buffered (disable response buffering for `/stream`; set appropriate flush behavior).
- Lock Icecast to localhost only.
- Install **Tailscale** (ask the user to run the login step themselves). Use `tailscale serve` (or Caddy with Tailscale certs) so the station is available over HTTPS at the Pi's tailnet name.
- Document in README how to invite friends to the tailnet or share the node.
- **Optional, ask first:** Cloudflare Tunnel for a public URL. Do not set this up without explicit confirmation, and if set up, add basic protection (e.g. Cloudflare Access) or confirm the user wants it fully public.

Acceptance:
- From a phone on mobile data (Tailscale on), `https://<pi-name>.<tailnet>.ts.net/stream` plays.
- Port 8000 is not reachable from the LAN (`nc -zv <pi-ip> 8000` fails from another machine).

### Phase 4: Weather brain (mood-controller)

Tasks:
- Python 3 FastAPI app in a venv, run by `lofi-controller.service`, bound to `127.0.0.1`.
- `weather.py`: poll **Open-Meteo** (free, no API key) `current` fields: `weather_code`, `is_day`, `precipitation`, `temperature_2m`. Handle timeouts and API failures gracefully (keep last known state; never crash).
- `mood.py` (pure functions, unit-tested):
  - Map WMO weather codes → condition:
    - Rain: 51–67, 80–82 (drizzle/rain/showers) → `rain`
    - Snow: 71–77, 85–86 → `snow`
    - Thunderstorm: 95–99 → `rain` (heavier)
    - 0–3, 45–48 → `clear` / `cloudy` / `fog`
  - Rain intensity → rain layer level (0 to `rain_volume_max`), scaled by precipitation.
  - Optional mood override: snow → prefer `evening`-style warm set during day hours (make this configurable, default on).
- `liquidsoap.py`: push `mood` and `rain_level` to Liquidsoap. Liquidsoap must **smooth** volume changes over `rain_fade_seconds` (no jumps).
- Liquidsoap: add looped `/srv/lofi/ambience/rain.ogg` mixed under the music with the controllable, smoothed amplitude.
- Endpoints:
  - `GET /api/now` → current track title/artist (from Icecast `status-json.xsl` or Liquidsoap metadata), mood, weather condition, temperature.
  - `GET /api/listeners` → current listener count from Icecast stats.
  - `POST /api/mood` (local/admin only, password from `.env`) → force mood or `auto`; also force a fake weather condition for testing.
- Unit tests for mood mapping with pytest.

Acceptance:
- `pytest` passes.
- Forcing `rain` via `/api/mood` fades rain in over ~20 s; setting `auto` fades back to real conditions.
- Disconnecting the network doesn't break the stream; controller logs the error and retries.

### Phase 5: The web player (PWA)

Design goals: calm, minimal, beautiful, instant. One big play button. Works great on phones. No framework required (vanilla JS is fine); keep total page weight small.

Features:
- **Play/pause** using an `<audio>` element pointed at `/stream`. On play, reconnect fresh (avoid stale buffered audio); auto-reconnect with backoff if the stream drops.
- **Now playing:** track title, current mood, weather icon + temperature, from `/api/now`, refreshed every ~15 s.
- **Listener presence:** "N listening" from `/api/listeners`, shown subtly (e.g. small glowing dots).
- **Ambient mixer:** sliders for rain, café, fireplace, tape hiss. Looped files from `web/ambience/`. Remember slider values in `localStorage` (wrapped in try/catch). Note: on iOS, Web Audio mixing may pause when the screen locks; prefer separate `<audio loop>` elements with `.volume` where Web Audio isn't required, and document the limitation.
- **Focus mode:** Pomodoro (25/5 default, configurable). Gentle chime at transitions (soft, short, mixed over the music, not jarring). Show remaining time unobtrusively. Remember settings.
- **Media Session API:** title/artist/artwork on lock screen; play/pause handlers.
- **PWA:** `manifest.webmanifest` (name, icons, `display: standalone`, theme colors), service worker that caches the app shell only. **Never cache `/stream` or `/api/*`.**
- **Visual mood:** background subtly shifts with mood/time (warm morning, soft day, dusk evening, deep night) and shows gentle rain/snow particles matching real weather. Respect `prefers-reduced-motion`.
- **Accessibility:** keyboard operable, proper labels, good contrast.
- Include a "Copy stream URL" button for use in VLC/radio apps.

Acceptance:
- Lighthouse PWA/installability checks pass (or document any that can't over Tailscale).
- "Add to Home Screen" works on iOS and Android; opening it and tapping play starts audio within ~2 s.
- Lock-screen controls show track info.
- Playback continues with the screen off on Android; document iOS behavior.

### Phase 6: Hardening & operations

- Log rotation for all services (journald limits).
- Health check: a small script/timer that verifies the stream mount is live and restarts Liquidsoap if not.
- Reduce SD card wear: keep logs in journald with size limits; music on USB storage if available.
- `install.sh` is idempotent and documented.
- README sections: setup from a fresh Pi, adding music, changing schedule/location, inviting friends, backups, troubleshooting (no audio, stream stutters, Tailscale issues), and how to update.
- Optional (ask first): an additional **Opus** mount at lower bitrate for mobile data savings.

---

## 7. Music sourcing & licensing (important)

- Do **not** download or rip music from YouTube, Spotify, or other streaming services. Rebroadcasting it is not permitted.
- Acceptable sources: the user's own music; tracks with licenses that allow streaming/broadcast (e.g. some Creative Commons tracks, Pixabay Music, Free Music Archive). Licenses vary per track; note any attribution requirements.
- Maintain `CREDITS.md` listing every track, artist, source URL, and license. Optionally show credits in the player.
- Ambience loops (rain, café, fireplace, tape hiss) must also be from permissively licensed sources, or recorded/generated by the user. A simple tape-hiss/noise loop can be generated procedurally (e.g. with SoX).

---

## 8. Future ideas (do not build unless asked)

- **Generative lofi layer:** procedurally generated chord loops + drums (e.g. from sample packs) mixed into the night mood, so the station is never the same twice.
- Shared "study session" mode: synchronized Pomodoro for everyone listening.
- Seasonal moods (holiday, summer) and sunrise/sunset-based schedule instead of fixed times.
- Listener "favourite" button that boosts a track's weight in rotation.
- Small e-ink or LED display on the Pi showing now playing and weather.

---

## 9. Definition of done

- Stream runs 24/7, survives reboots and network blips, never goes silent.
- Accessible securely from anywhere via Tailscale with HTTPS.
- Moods change by time and real weather with smooth transitions.
- PWA is installable, one-tap play, lock-screen controls, ambient mixer, focus mode.
- Everything reproducible from the repo + README on a fresh Pi.
