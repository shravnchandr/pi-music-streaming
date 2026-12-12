#!/usr/bin/liquidsoap
# Lofi Station: audio engine, v1 (Phase 1)
# Targets Liquidsoap >= 2.2. Verify against `liquidsoap --version` on the Pi
# before deploying; syntax differs between major versions.
#
# Config comes from environment variables (see .env.example), loaded by systemd.

settings.log.stdout.set(true)
settings.log.file.set(false)
settings.log.level.set(3)

def env(name, default) =
  v = environment.get(name)
  if v == "" then default else v end
end

music_dir   = env("LOFI_MUSIC_DIR", "/srv/lofi/music")
mount       = env("LOFI_STREAM_MOUNT", "lofi")
stream_name = env("LOFI_STREAM_NAME", "Lofi Station")
stream_desc = env("LOFI_STREAM_DESCRIPTION", "Context-aware lofi radio")
source_pw   = environment.get("ICECAST_SOURCE_PASSWORD")

# --- Sources -----------------------------------------------------------------

# Random order; reload automatically when files are added/removed.
day = playlist(id="day", mode="randomize", reload_mode="watch", "#{music_dir}/day")
backup = playlist(id="fallback", mode="randomize", reload_mode="watch", "#{music_dir}/fallback")

# day -> fallback folder, switching only at track boundaries.
music = fallback(id="music", track_sensitive=true, [day, backup])

# Consistent loudness across tracks (dynamic normalization).
music = normalize(music)

# Smooth transitions between tracks.
music = crossfade(duration=5., music)

# Never die: if every folder is empty, emit silence so the mount stays up.
radio = fallback(id="radio", track_sensitive=false, [music, blank(id="silence")])

# --- Output ------------------------------------------------------------------

# Encoder parameters must be literals; keep in sync with [stream] in station.toml.
output.icecast(
  %mp3(bitrate=128, samplerate=44100, stereo=true),
  id="icecast",
  host="127.0.0.1",
  port=8000,
  password=source_pw,
  mount=mount,
  name=stream_name,
  description=stream_desc,
  genre="Lofi",
  radio
)
