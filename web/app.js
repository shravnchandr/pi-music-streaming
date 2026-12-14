// Lofi player: shuffles albums served by Caddy from /music/, crossfades where
// the browser allows it, and shuffles parts of a scene from /video/ behind everything.

const CROSSFADE_S = 4;
const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|opus|flac|wav)$/i;
const VIDEO_EXT = /\.(mp4|webm)$/i;
const ALL = "__all__";
const FAVS = "__favs__";
const AUTO = "__auto__";

const $ = (id) => document.getElementById(id);
const ui = {
  station: $("station"), stationName: $("station-name"), picker: $("picker"),
  stationList: $("station-list"), sceneH: $("scene-h"), sceneList: $("scene-list"),
  sfxToggle: $("sfx-toggle"),
  sceneCycle: $("scene-cycle"), sceneBadge: $("scene-badge"),
  xfadePill: $("xfade-pill"), xfadeSvg: $("xfade-svg"), xfadePath: $("xfade-path"), xfadeLabel: $("xfade-label"),
  themeToggle: $("theme-toggle"),
  vinylStage: $("vinyl-stage"), vinylGlow: $("vinyl-glow"), vinylDrag: $("vinyl-drag"), vinylSpring: $("vinyl-spring"),
  vinylFavPip: $("vinyl-fav-pip"), favBurst: $("fav-burst"), tonearmPivot: $("tonearm-pivot"),
  now: $("now"), cover: $("cover"), title: $("title"), artist: $("artist"),
  prev: $("prev"), play: $("play"), next: $("next"),
  seek: $("seek"), wActive: $("w-active"), wThumb: $("w-thumb"), wRest: $("w-rest"),
  elapsed: $("elapsed"), duration: $("duration"),
  volume: $("volume"), mute: $("mute"), vol: $("vol"),
  status: $("status"), videoToggle: $("video-toggle"),
  clock: $("clock"), toast: $("toast"),
  liner: $("liner"), linerArt: $("liner-art"), linerTitle: $("liner-title"),
  linerArtist: $("liner-artist"), linerAlbum: $("liner-album"),
  linerFav: $("liner-fav"), linerFavLabel: $("liner-fav-label"),
  linerList: $("liner-list"), linerEmpty: $("liner-empty"),
  tabUpnext: $("tab-upnext"), tabRecent: $("tab-recent"),
};

const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(`lofi.${key}`);
      return v === null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(`lofi.${key}`, JSON.stringify(value)); } catch { /* private mode */ }
  },
};

// iOS ignores HTMLMediaElement.volume (recent versions even read the new value back while
// playing at full volume), so detect it by name: no crossfades and no volume slider there.
// `muted` does work on iOS, so mute is available everywhere.
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1); // iPadOS reports as a Mac
const canFade = !isIOS && (() => { const a = new Audio(); a.volume = 0.5; return a.volume === 0.5; })();
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

let config = { albums: {}, defaultColor: "#f4c98b", zenAfterSeconds: 7 };
const colorFor = (album) => config.albums?.[album]?.color ?? config.defaultColor;

// ------------------------------------------------------------------ theme ---

const THEME_MODES = ["dark", "light", "auto"];
const THEME_LABELS = { dark: "Dark tonal", light: "Light tonal", auto: "Auto NYC sun" };
let themeMode = THEME_MODES.includes(store.get("theme", "dark")) ? store.get("theme", "dark") : "dark";
let currentSeed = { h: 32, s: 72 };
const seedCache = new Map();

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h * 360, s * 100, l * 100];
}

function hexToSeed(hex) {
  const m = String(hex || "").replace("#", "");
  if (m.length !== 6) return { h: 32, s: 72 };
  const n = parseInt(m, 16);
  const [h, s] = rgbToHsl((n >> 16) & 255, (n >> 8) & 255, n & 255);
  return { h, s: Math.max(48, Math.min(86, s)) };
}

function hsl(h, s, l, a = 1) {
  h = ((h % 360) + 360) % 360;
  return a < 1
    ? `hsla(${h.toFixed(0)}, ${s.toFixed(0)}%, ${l.toFixed(0)}%, ${a})`
    : `hsl(${h.toFixed(0)}, ${s.toFixed(0)}%, ${l.toFixed(0)}%)`;
}

/** True when the sun is above the horizon in NYC (40.7128° N, 74.0060° W). */
function isNycDaytime(date = new Date()) {
  const RAD = Math.PI / 180;
  const lat = 40.7128 * RAD;
  const lon = -74.0060 * RAD;
  const n = date.getTime() / 86_400_000 - 10_957.5; // days since J2000.0
  const L = (280.460 + 0.9856474 * n) % 360;
  const g = (357.528 + 0.9856003 * n) * RAD;
  const lam = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD;
  const eps = (23.439 - 0.0000004 * n) * RAD;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const gmst = (280.46061837 + 360.98564736629 * n) * RAD;
  const ha = gmst + lon - ra;
  const sinElev = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(ha);
  return sinElev > -0.0145; // -0.833° accounts for solar radius + atmospheric refraction
}

function applyTonalScheme(seed) {
  currentSeed = seed;
  const { h: seedH, s: seedS } = seed;
  const light = themeMode === "light" || (themeMode === "auto" && isNycDaytime());
  const tertH = (seedH + 46) % 360;

  const tokens = light ? {
    "--bg": hsl(seedH, Math.min(35, seedS * 0.45), 96),
    "--surface": hsl(seedH, Math.min(38, seedS * 0.48), 93),
    "--surface-high": hsl(seedH, Math.min(36, seedS * 0.45), 87),
    "--surface-bright": hsl(seedH, Math.min(34, seedS * 0.42), 81),
    "--primary": hsl(seedH, Math.min(82, seedS), 34),
    "--on-primary": "#ffffff",
    "--primary-container": hsl(seedH, Math.min(88, seedS + 10), 86),
    "--on-primary-container": hsl(seedH, Math.min(85, seedS), 14),
    "--secondary-container": hsl(seedH - 12, Math.min(46, seedS * 0.6), 84),
    "--on-secondary-container": hsl(seedH - 12, Math.min(60, seedS), 18),
    "--tertiary": hsl(tertH, Math.min(72, seedS), 36),
    "--on-tertiary": "#ffffff",
    "--on-surface": hsl(seedH, 24, 13),
    "--on-surface-var": hsl(seedH, 16, 35),
    "--outline-subtle": "rgba(25, 18, 20, 0.14)",
    "--track-inactive": "rgba(255, 255, 255, 0.34)",
    "--scrim-top": "rgba(18, 14, 16, 0.25)",
    "--scrim-bot": "rgba(16, 12, 14, 0.64)",
    "--hero-fg": "#ffffff",
    "--hero-sub": hsl(seedH, Math.min(94, seedS + 14), 84),
    "--vibe": hsl(seedH, Math.min(86, seedS), 56),
  } : {
    "--bg": hsl(seedH, Math.min(26, seedS * 0.35), 8),
    "--surface": hsl(seedH, Math.min(28, seedS * 0.38), 13),
    "--surface-high": hsl(seedH, Math.min(30, seedS * 0.42), 18),
    "--surface-bright": hsl(seedH, Math.min(32, seedS * 0.45), 25),
    "--primary": hsl(seedH, Math.min(92, seedS + 14), 76),
    "--on-primary": hsl(seedH, Math.min(80, seedS), 13),
    "--primary-container": hsl(seedH, Math.min(72, seedS * 0.85), 25),
    "--on-primary-container": hsl(seedH, Math.min(92, seedS + 12), 89),
    "--secondary-container": hsl(seedH - 12, Math.min(34, seedS * 0.48), 26),
    "--on-secondary-container": hsl(seedH - 12, Math.min(75, seedS), 90),
    "--tertiary": hsl(tertH, Math.min(82, seedS), 78),
    "--on-tertiary": hsl(tertH, Math.min(70, seedS), 15),
    "--on-surface": hsl(seedH, 24, 95),
    "--on-surface-var": hsl(seedH, 16, 76),
    "--outline-subtle": "rgba(255, 255, 255, 0.12)",
    "--track-inactive": hsl(seedH, 60, 82, 0.25),
    "--scrim-top": "rgba(10, 8, 14, 0.34)",
    "--scrim-bot": "rgba(10, 8, 14, 0.72)",
    "--hero-fg": hsl(seedH, 24, 96),
    "--hero-sub": hsl(seedH, Math.min(92, seedS + 14), 76),
    "--vibe": hsl(seedH, Math.min(92, seedS + 14), 72),
  };

  const root = document.documentElement.style;
  Object.entries(tokens).forEach(([k, v]) => root.setProperty(k, v));
  root.colorScheme = light ? "light" : "dark";
  document.body.dataset.themeMode = themeMode;
  ui.themeToggle.setAttribute("aria-label", `Theme: ${THEME_LABELS[themeMode]}`);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute("content", tokens["--bg"]);
}

/** Sample a cover <img> into 30 hue bins weighted by chroma & mid-lightness. */
function extractCoverSeed(img, src, fallbackHex) {
  if (seedCache.has(src)) return seedCache.get(src);
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 48;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, 48, 48);
    const data = ctx.getImageData(0, 0, 48, 48).data;
    const bins = Array.from({ length: 30 }, () => ({ score: 0, hSum: 0, sSum: 0, count: 0 }));
    for (let i = 0; i < data.length; i += 4) {
      const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      if (l < 14 || l > 90 || s < 16) continue;
      const w = (s / 100) * (1 - Math.abs(l - 55) / 55);
      const b = bins[Math.floor(h / 12) % 30];
      b.score += w; b.hSum += h * w; b.sSum += s * w; b.count += w;
    }
    bins.sort((a, b) => b.score - a.score);
    const seed = bins[0].count > 0
      ? { h: bins[0].hSum / bins[0].count, s: Math.max(48, Math.min(88, bins[0].sSum / bins[0].count)) }
      : hexToSeed(fallbackHex);
    seedCache.set(src, seed);
    return seed;
  } catch {
    return hexToSeed(fallbackHex);
  }
}

function cycleTheme() {
  themeMode = THEME_MODES[(THEME_MODES.indexOf(themeMode) + 1) % THEME_MODES.length];
  store.set("theme", themeMode);
  applyTonalScheme(currentSeed);
  toast(THEME_LABELS[themeMode]);
}

ui.themeToggle.addEventListener("click", cycleTheme);

// ---------------------------------------------------------------- library ---

/** "Faubourgs - Dosi - Topic (128k).mp3" -> { title: "Faubourgs", artist: "Dosi" } */
function parseName(file) {
  const base = file
    .replace(AUDIO_EXT, "")
    .replace(/\s*\(\d+k\)\s*$/i, "")
    .replace(/\s+-\s+Topic\s*$/i, "")
    .normalize("NFC");
  const i = base.indexOf(" - ");
  return i < 0 ? { title: base, artist: "" } : { title: base.slice(0, i), artist: base.slice(i + 3) };
}

async function listDir(path) {
  const res = await fetch(path, { headers: { Accept: "application/json" }, cache: "no-store" });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  const base = new URL(path, location.origin);
  return (await res.json()).map((item) => ({
    ...item,
    name: item.name.replace(/\/$/, ""),
    path: new URL(item.url, base).pathname,
  }));
}

async function loadLibrary() {
  const dirs = (await listDir("/music/")).filter((i) => i.is_dir);
  const albums = await Promise.all(dirs.map(async (d) => {
    const dirPath = d.path.endsWith("/") ? d.path : `${d.path}/`;
    const files = (await listDir(dirPath)).filter((f) => !f.is_dir);
    const name = d.name.normalize("NFC");
    const cover = files.find((f) => /^cover\.(jpe?g|png|webp)$/i.test(f.name))?.path ?? null;
    return { name, cover, tracks: files.filter((f) => AUDIO_EXT.test(f.name)).map((f) => ({ src: f.path, album: name, ...parseName(f.name) })) };
  }));
  return albums.filter((a) => a.tracks.length).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Scenes live in /video/. A folder is a scene whose .mp4/.webm files are parts
 * shuffled like tracks, plus a poster.jpg. A loose <name>.mp4 (plus
 * <name>.jpg) is a single-part scene that simply loops.
 */
async function loadScenes() {
  const SMALL = new Set(["a", "an", "and", "at", "in", "of", "on", "the", "to"]);
  const UPPER = new Set(["nyc", "usa", "uk"]);
  const label = (id) => id.split(/[-_]+/).filter(Boolean).map((w, i) => (
    UPPER.has(w) ? w.toUpperCase() : i > 0 && SMALL.has(w) ? w : w[0].toUpperCase() + w.slice(1)
  )).join(" ");
  try {
    const items = await listDir("/video/");
    const byName = new Map(items.map((i) => [i.name, i]));
    const folders = await Promise.all(items.filter((i) => i.is_dir).map(async (d) => {
      const files = await listDir(d.path.endsWith("/") ? d.path : `${d.path}/`);
      const parts = files.filter((f) => !f.is_dir && VIDEO_EXT.test(f.name)).map((f) => f.path).sort();
      const poster = files.find((f) => /^poster\.(jpe?g|png|webp)$/i.test(f.name))?.path ?? null;
      return { id: d.name, label: label(d.name), parts, poster };
    }));
    const loose = items.filter((i) => !i.is_dir && VIDEO_EXT.test(i.name)).map((v) => {
      const id = v.name.replace(VIDEO_EXT, "");
      return { id, label: label(id), parts: [v.path], poster: byName.get(`${id}.jpg`)?.path ?? null };
    });
    // make-video.sh writes poster.jpg last, so a folder without one is still encoding.
    const ready = folders.filter((sc) => sc.poster);
    return [...ready, ...loose].filter((sc) => sc.parts.length).sort((a, b) => a.label.localeCompare(b.label));
  } catch { return []; }
}

// ------------------------------------------------------------------ state ---

let albums = [];
let scenes = [];
let station = store.get("station", store.get("album", ALL));
let sceneChoice = store.get("scene", AUTO);
let queue = [];
const history = [];
const favorites = new Set(Array.isArray(store.get("favorites", [])) ? store.get("favorites", []) : []);
let current = null;
let playing = false;

const isModalOpen = () => ui.picker.open || ui.liner.open;

function favoriteTracks() {
  return albums.flatMap((a) => a.tracks).filter((t) => favorites.has(t.src));
}

function tracksFor(choice) {
  if (choice === ALL) return albums.flatMap((a) => a.tracks);
  if (choice === FAVS) return favoriteTracks();
  return albums.find((a) => a.name === choice)?.tracks ?? [];
}

function shuffle(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  if (a.length > 1 && a[0].src === current?.src) a.push(a.shift());
  return a;
}

function nextTrack() {
  if (!queue.length) queue = shuffle(tracksFor(station));
  return queue.shift();
}

/** Top up the queue for Up Next display without disturbing already-queued tracks. */
function ensureQueue(min = 4) {
  const pool = tracksFor(station);
  if (!pool.length) return;
  const target = Math.min(min, pool.length);
  if (queue.length >= target) return;
  const last = queue[queue.length - 1]?.src ?? current?.src;
  const fresh = shuffle(pool);
  if (fresh.length > 1 && fresh[0].src === last) fresh.push(fresh.shift());
  const existing = new Set(queue.map((t) => t.src));
  for (const t of fresh) {
    if (queue.length >= target) break;
    if (!existing.has(t.src) && (pool.length === 1 || t.src !== current?.src)) {
      queue.push(t);
      existing.add(t.src);
    }
  }
}

// ----------------------------------------------------------------- volume ---

let master = store.get("volume", 0.8);
let muted = store.get("muted", false);

const decks = canFade ? [new Audio(), new Audio()] : [new Audio()];
decks.forEach((d) => { d.preload = "auto"; d.level = 1; });
let active = 0;
const deck = () => decks[active];
const fadeTimers = new Map();

function applyVolume(d) {
  d.muted = muted;
  if (canFade) d.volume = Math.max(0, Math.min(1, d.level * master));
}

function setMaster(v, { announce = false } = {}) {
  master = Math.max(0, Math.min(1, v));
  if (master > 0) muted = false;
  store.set("volume", master);
  store.set("muted", muted);
  decks.forEach(applyVolume);
  renderVolume();
  if (announce) toast(muted ? "Muted" : `Volume ${Math.round(master * 100)}%`);
}

function toggleMute() {
  muted = !muted;
  store.set("muted", muted);
  decks.forEach(applyVolume);
  renderVolume();
  toast(muted ? "Muted" : canFade ? `Volume ${Math.round(master * 100)}%` : "Unmuted");
}

function renderVolume() {
  const shown = muted ? 0 : master;
  ui.vol.value = String(Math.round(shown * 100));
  ui.vol.style.setProperty("--p", `${shown * 100}%`);
  ui.mute.setAttribute("aria-pressed", String(muted || (canFade && master === 0)));
  ui.mute.setAttribute("aria-label", muted ? "Unmute" : "Mute");
}

/** Equal-power fade: sin/cos curves keep perceived loudness steady mid-crossfade. */
function fade(d, direction, seconds) {
  clearInterval(fadeTimers.get(d));
  return new Promise((resolve) => {
    const from = d.level;
    const start = performance.now();
    const timer = setInterval(() => {
      const t = Math.min(1, (performance.now() - start) / (seconds * 1000));
      d.level = direction === "in"
        ? from + (1 - from) * Math.sin((t * Math.PI) / 2)
        : from * Math.cos((t * Math.PI) / 2);
      applyVolume(d);
      if (t >= 1) { clearInterval(timer); fadeTimers.delete(d); resolve(); }
    }, 40);
    fadeTimers.set(d, timer);
  });
}

function stopDeck(d) {
  clearInterval(fadeTimers.get(d));
  d.pause();
  d.removeAttribute("src");
  d.load();
}

// -------------------------------------------------- audio fx & analyser ---

// On iOS/iPadOS, routing <audio> through createMediaElementSource() breaks background
// and lock-screen playback when Safari suspends the AudioContext. Only attach the
// AnalyserNode on non-iOS browsers; iOS uses a subtle rhythmic fallback envelope instead.
// Synthesized vinyl SFX still run on all platforms because they never touch <audio>.
let audioCtx = null;
let analyser = null;
let freqData = null;
let decksWired = false;
let sfxOn = store.get("sfx", false);

function ensureAudioCtx() {
  if (audioCtx) {
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    return audioCtx;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try {
    audioCtx = new AC();
  } catch {
    return null;
  }
  return audioCtx;
}

function ensureAnalyser() {
  if (isIOS || reducedMotion) return;
  const ctx = ensureAudioCtx();
  if (!ctx || decksWired) return;
  try {
    analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.78;
    freqData = new Uint8Array(analyser.frequencyBinCount);
    analyser.connect(ctx.destination);
    decks.forEach((d) => {
      ctx.createMediaElementSource(d).connect(analyser);
    });
    decksWired = true;
  } catch {
    analyser = null;
    freqData = null;
  }
}

/** Sample low-end bass energy (0..1) from the live AnalyserNode, or a gentle fallback on iOS/mute. */
function sampleBass() {
  if (!playing) return 0;
  if (analyser && freqData && !muted && master > 0.02) {
    analyser.getByteFrequencyData(freqData);
    // Bins 0..3 cover ~0..680 Hz at 44.1/48 kHz (kick + bassline).
    const avg = (freqData[0] + freqData[1] + freqData[2] + freqData[3]) / (4 * 255);
    if (avg > 0.005) return Math.min(1, avg * 1.15);
  }
  if (muted) return 0.14;
  // Subtle ~88 BPM lofi pulse fallback on iOS or quiet track intros.
  const beat = Math.pow(Math.max(0, Math.sin(wavePhase * 0.46)), 6);
  return 0.16 + beat * 0.36;
}

/** Warm vinyl needle-drop: soft stylus thump + brief band-limited LP crackle. */
function playNeedleDrop() {
  const vol = canFade ? master : 1;
  if (!sfxOn || muted || vol <= 0) return;
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(108, now);
  osc.frequency.exponentialRampToValueAtTime(38, now + 0.09);
  g.gain.setValueAtTime(0.14 * vol, now);
  g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
  osc.connect(g).connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.12);

  const len = Math.floor(ctx.sampleRate * 0.25);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    const pop = Math.random() < 0.005 ? (Math.random() * 2 - 1) * 0.75 : 0;
    ch[i] = ((Math.random() * 2 - 1) * 0.024 + pop) * (1 - i / len);
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = 1850;
  bp.Q.value = 0.9;
  const cg = ctx.createGain();
  cg.gain.value = 0.18 * vol;
  src.connect(bp).connect(cg).connect(ctx.destination);
  src.start(now);
}

/** Soft two-note warm chime when favoriting or unfavoriting a track. */
function playFavChime(added) {
  const vol = canFade ? master : 1;
  if (!sfxOn || muted || vol <= 0) return;
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const notes = added ? [587.33, 880] : [440, 329.63];
  notes.forEach((f, idx) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "triangle";
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, now + idx * 0.06);
    g.gain.linearRampToValueAtTime(0.085 * vol, now + idx * 0.06 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.06 + 0.22);
    o.connect(g).connect(ctx.destination);
    o.start(now + idx * 0.06);
    o.stop(now + idx * 0.06 + 0.24);
  });
}

function renderSfxToggle() {
  ui.sfxToggle.setAttribute("aria-checked", String(sfxOn));
}

function toggleSfx() {
  sfxOn = !sfxOn;
  store.set("sfx", sfxOn);
  renderSfxToggle();
  if (sfxOn) playNeedleDrop();
  toast(sfxOn ? "Vinyl sound on" : "Vinyl sound off");
}

ui.sfxToggle.addEventListener("click", toggleSfx);

// ------------------------------------------------------- crossfade morph ---

const MORPH_SHAPES = [
  "M50 3 C57 3 60 11 66 13 C72 15 80 10 85 15 C90 20 85 28 87 34 C89 40 97 43 97 50 C97 57 89 60 87 66 C85 72 90 80 85 85 C80 90 72 85 66 87 C60 89 57 97 50 97 C43 97 40 89 34 87 C28 85 20 90 15 85 C10 80 15 72 13 66 C11 60 3 57 3 50 C3 43 11 40 13 34 C15 28 10 20 15 15 C20 10 28 15 34 13 C40 11 43 3 50 3 Z",
  "M50 6 C66 6 70 20 80 20 C90 20 94 34 94 50 C94 66 90 80 80 80 C70 80 66 94 50 94 C34 94 30 80 20 80 C10 80 6 66 6 50 C6 34 10 20 20 20 C30 20 34 6 50 6 Z",
  "M50 3 L61 17 L79 13 L81 31 L97 41 L88 57 L94 74 L77 81 L71 97 L53 91 L37 97 L30 81 L13 77 L17 59 L4 47 L16 33 L15 15 L33 17 Z",
  "M50 8 C76 8 92 24 92 50 C92 76 76 92 50 92 C24 92 8 76 8 50 C8 24 24 8 50 8 Z",
];
let activityInterval = null;
let activityHideTimer = null;
let activityStep = 0;

/** Show the M3E shape-morphing badge while loading or crossfading; clears all timers when done. */
function showActivity(label, autoHideMs = 0) {
  ui.xfadeLabel.textContent = label;
  ui.xfadePill.classList.add("active");
  ui.xfadePill.setAttribute("aria-hidden", "false");
  clearInterval(activityInterval);
  clearTimeout(activityHideTimer);
  const step = () => {
    activityStep = (activityStep + 1) % MORPH_SHAPES.length;
    ui.xfadePath.setAttribute("d", MORPH_SHAPES[activityStep]);
    ui.xfadeSvg.style.transform = `rotate(${activityStep * 90}deg)`;
  };
  step();
  if (!reducedMotion) activityInterval = setInterval(step, 620);
  if (autoHideMs > 0) activityHideTimer = setTimeout(hideActivity, autoHideMs);
}

function hideActivity() {
  clearInterval(activityInterval);
  clearTimeout(activityHideTimer);
  activityInterval = null;
  activityHideTimer = null;
  ui.xfadePill.classList.remove("active");
  ui.xfadePill.setAttribute("aria-hidden", "true");
}

// ----------------------------------------------------------------- player ---

let errorStreak = 0;
let busy = false;

async function start(track, { crossfade = false, record = true, auto = false } = {}) {
  if (busy || !track) {
    if (!track) setStatus("No music found on the Pi.");
    return;
  }
  busy = true;
  let loadTimer = null;
  let showedLoading = false;
  try {
    const outgoing = deck();
    const useFade = crossfade && decks.length === 2 && !outgoing.paused;
    const incoming = useFade ? decks[1 - active] : outgoing;

    // Only move history and the UI once the track actually plays.
    const commit = () => {
      if (record && current) {
        history.push(current);
        if (history.length > 100) history.shift();
      }
      current = track;
      showTrack(track, { auto });
    };

    incoming.src = track.src;
    incoming.level = useFade ? 0 : 1;
    applyVolume(incoming);
    ensureAnalyser();
    loadTimer = setTimeout(() => { showedLoading = true; showActivity("Loading…"); }, 350);
    try {
      await incoming.play();
    } catch (err) {
      // Autoplay blocked: the track is loaded on the active deck, so show it and
      // let the play button start it. On another deck, keep it for next time.
      if (err?.name === "NotAllowedError") {
        if (incoming === deck()) commit();
        else { stopDeck(incoming); queue.unshift(track); }
      }
      throw err;
    } finally {
      clearTimeout(loadTimer);
    }
    commit();
    errorStreak = 0;
    setStatus("");

    if (useFade) {
      active = 1 - active;
      showActivity("Crossfading…", CROSSFADE_S * 1000);
      fade(incoming, "in", CROSSFADE_S);
      fade(outgoing, "out", CROSSFADE_S).then(() => { if (outgoing !== deck()) stopDeck(outgoing); });
    } else if (showedLoading) {
      hideActivity();
    }
  } catch (err) {
    if (showedLoading) hideActivity();
    if (err?.name === "NotAllowedError") setPlaying(false);
    else if (err?.name !== "AbortError") onTrackError();
  } finally {
    clearTimeout(loadTimer);
    busy = false;
  }
}

// Check `busy` before taking from the queue so a skip mid-transition never drops a track.
const advance = (opts) => (busy ? undefined : start(nextTrack(), opts));

function previous() {
  const d = deck();
  if (!current || busy) return;
  if (d.currentTime > 3 || !history.length) { d.currentTime = 0; return; }
  queue.unshift(current);
  if (!playing) setPlaying(true);
  start(history.pop(), { crossfade: true, record: false });
}

function onTrackError() {
  errorStreak += 1;
  const delay = errorStreak > 5 ? Math.min(30, 2 ** (errorStreak - 5)) * 1000 : 800;
  if (errorStreak > 5) setStatus("Can't reach the music. Retrying…");
  setTimeout(() => { if (playing) advance(); }, delay);
}

decks.forEach((d) => {
  d.addEventListener("timeupdate", () => {
    if (d !== deck()) return;
    renderProgress();
    if (decks.length === 2 && playing && d.duration > CROSSFADE_S * 3 && d.duration - d.currentTime <= CROSSFADE_S) {
      advance({ crossfade: true, auto: true });
    }
  });
  d.addEventListener("durationchange", () => { if (d === deck()) renderProgress(); });
  d.addEventListener("ended", () => { if (d === deck() && playing) advance({ auto: true }); });
  d.addEventListener("error", () => { if (d === deck() && playing && d.getAttribute("src")) onTrackError(); });
});

async function play() {
  const wasPaused = !playing;
  setPlaying(true);
  ensureAnalyser();
  if (!current) return advance();
  if (wasPaused) playNeedleDrop();
  const d = deck();
  decks.forEach((x) => { if (x !== d) stopDeck(x); });
  clearInterval(fadeTimers.get(d));
  d.level = 1;
  applyVolume(d);
  try { await d.play(); } catch { advance(); }
}

function pause() {
  setPlaying(false);
  hideActivity();
  decks.forEach((d) => (d === deck() ? (clearInterval(fadeTimers.get(d)), d.pause()) : stopDeck(d)));
}

const togglePlay = () => (playing ? pause() : play());

function setPlaying(on) {
  playing = on;
  document.body.classList.toggle("paused", !on);
  ui.play.classList.toggle("playing", on);
  ui.play.setAttribute("aria-label", on ? "Pause" : "Play");
  updateTonearm();
  if (on) {
    waveVel += 1.6;
    startWaveLoop();
  }
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = on ? "playing" : "paused";
  wake();
}

// --------------------------------------------------- progress & wave ---

let dragging = false;
let seekPct = 0; // 0..1
let wavePhase = 0;
let waveAmp = 0;
let waveVel = 0;
let bassSmooth = 0;
let rafId = null;

const fmt = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "0:00");

let isDraggingVinyl = false;

function updateTonearm() {
  const armDeg = playing && !isDraggingVinyl ? (20 + seekPct * 12) : 0;
  ui.tonearmPivot.style.transform = `rotate(${armDeg.toFixed(1)}deg)`;
}

function drawWave(pct, amp, phase) {
  const W = 800;
  const xEnd = Math.max(8, Math.min(W - 14, W * pct));
  if (amp < 0.08) {
    ui.wActive.setAttribute("d", `M 2 13 L ${Math.max(2, xEnd - 4).toFixed(1)} 13`);
  } else {
    let d = `M 2 ${(13 + Math.sin(phase) * amp).toFixed(2)}`;
    for (let x = 5; x <= xEnd - 4; x += 3) {
      d += ` L ${x.toFixed(1)} ${(13 + Math.sin(x * 0.24 - phase) * amp).toFixed(2)}`;
    }
    ui.wActive.setAttribute("d", d);
  }
  ui.wThumb.setAttribute("x", (xEnd - 3).toFixed(1));
  ui.wRest.setAttribute("x1", (xEnd + 8).toFixed(1));
}

function renderProgress() {
  if (dragging) return;
  const d = deck();
  seekPct = d.duration ? Math.max(0, Math.min(1, d.currentTime / d.duration)) : 0;
  ui.seek.value = String(Math.round(seekPct * 1000));
  ui.elapsed.textContent = fmt(d.currentTime);
  ui.duration.textContent = fmt(d.duration);
  updateTonearm();
  if (rafId === null) drawWave(seekPct, 0, 0);
}

ui.seek.addEventListener("input", () => {
  dragging = true;
  seekPct = Number(ui.seek.value) / 1000;
  ui.elapsed.textContent = fmt(seekPct * (deck().duration || 0));
  updateTonearm();
  if (playing && !reducedMotion) {
    waveVel += 0.9;
    startWaveLoop();
  } else {
    drawWave(seekPct, 0, 0);
  }
});
ui.seek.addEventListener("change", () => {
  const d = deck();
  if (d.duration) d.currentTime = (Number(ui.seek.value) / 1000) * d.duration;
  dragging = false;
  renderProgress();
});

function resetVinylGlow() {
  bassSmooth = 0;
  ui.vinylGlow.style.transform = "";
  ui.vinylGlow.style.opacity = "";
}

function waveLoop() {
  rafId = null;
  if (document.hidden || reducedMotion) return;

  const rawBass = sampleBass();
  bassSmooth += (rawBass - bassSmooth) * 0.18;

  // Music-reactive wavy scrubber amplitude & subtle phase energy
  const targetAmp = playing ? (2.2 + bassSmooth * 4.2) : 0;
  waveVel = (waveVel + (targetAmp - waveAmp) * 0.11) * 0.78;
  waveAmp = Math.max(0, waveAmp + waveVel);
  if (playing) wavePhase += 0.08 + bassSmooth * 0.045;

  // Stop scheduling frames once paused and the wave has flattened to rest.
  if (!playing && waveAmp < 0.05 && Math.abs(waveVel) < 0.02) {
    waveAmp = 0;
    waveVel = 0;
    resetVinylGlow();
    drawWave(seekPct, 0, 0);
    return;
  }

  // Bass-breathing vinyl halo while playing
  if (playing) {
    ui.vinylGlow.style.transform = `scale(${(0.90 + bassSmooth * 0.38).toFixed(3)})`;
    ui.vinylGlow.style.opacity = (0.24 + bassSmooth * 0.44).toFixed(3);
  }

  drawWave(seekPct, waveAmp, wavePhase);
  rafId = requestAnimationFrame(waveLoop);
}

function startWaveLoop() {
  if (reducedMotion || document.hidden) {
    resetVinylGlow();
    drawWave(seekPct, 0, 0);
    return;
  }
  if (!playing && waveAmp === 0 && waveVel === 0) {
    resetVinylGlow();
    drawWave(seekPct, 0, 0);
    return;
  }
  if (rafId === null) rafId = requestAnimationFrame(waveLoop);
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden && rafId !== null) { cancelAnimationFrame(rafId); rafId = null; resetVinylGlow(); }
  else if (!document.hidden && (playing || waveAmp > 0 || Math.abs(waveVel) > 0.02)) startWaveLoop();
});

// --------------------------------------------------------------- now playing ---

function setStatus(text) { ui.status.textContent = text; }

function showTrack(track, { auto = false } = {}) {
  const showAlbum = station === ALL || station === FAVS;
  ui.title.textContent = track.title;
  ui.artist.replaceChildren(document.createTextNode(track.artist || track.album));
  if (showAlbum && track.artist) {
    const tag = document.createElement("span");
    tag.className = "album-tag";
    tag.textContent = ` · ${track.album}`;
    ui.artist.append(tag);
  }
  document.title = `${track.title} · Lofi`;
  showCover(coverFor(track.album), colorFor(track.album));
  renderFavoriteUI();
  if (ui.liner.open) renderLiner();

  // Expressive spring drop-in for vinyl + text + excited wave splash
  ui.now.classList.remove("swap");
  ui.vinylSpring.classList.remove("drop-in");
  void ui.now.offsetWidth; // restart the animation
  ui.now.classList.add("swap");
  ui.vinylSpring.classList.add("drop-in");

  ui.seek.disabled = false;
  seekPct = 0;
  ui.seek.value = "0";
  ui.elapsed.textContent = "0:00";
  ui.duration.textContent = "0:00";
  updateTonearm();
  if (playing) {
    waveVel += 2.6;
    if (!auto) playNeedleDrop();
    startWaveLoop();
  } else {
    drawWave(0, 0, 0);
  }

  if ("mediaSession" in navigator) {
    const poster = currentPoster();
    const cover = coverFor(track.album);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album,
      artwork: [
        ...(cover ? [{ src: cover, sizes: "600x600", type: "image/jpeg" }] : []),
        ...(poster ? [{ src: poster, sizes: "1280x720", type: "image/jpeg" }] : []),
        { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      ],
    });
  }
}

const coverFor = (album) => albums.find((a) => a.name === album)?.cover ?? null;

// ----------------------------------------- favorites, vinyl gestures & liner ---

const BURST_SVGS = [
  '<svg viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>',
  `<svg viewBox="0 0 100 100"><path d="${MORPH_SHAPES[1]}"/></svg>`,
  '<svg viewBox="0 0 24 24"><path d="M12 1l2.8 8.2L23 12l-8.2 2.8L12 23l-2.8-8.2L1 12l8.2-2.8z"/></svg>',
  `<svg viewBox="0 0 100 100"><path d="${MORPH_SHAPES[0]}"/></svg>`,
];

function burstFavoriteShapes() {
  if (reducedMotion) return;
  const specs = [
    { angle: -115, dist: 72, svg: 0, col: "var(--tertiary)", rot: -28 },
    { angle: -70,  dist: 78, svg: 2, col: "var(--primary)",  rot: 42 },
    { angle: -30,  dist: 68, svg: 1, col: "var(--tertiary)", rot: 55 },
    { angle: 25,   dist: 66, svg: 2, col: "var(--primary)",  rot: -40 },
    { angle: 145,  dist: 68, svg: 1, col: "var(--primary)",  rot: -50 },
    { angle: -155, dist: 70, svg: 3, col: "var(--tertiary)", rot: 65 },
    { angle: -92,  dist: 90, svg: 0, col: "var(--primary)",  rot: 18 },
  ];
  specs.forEach((p, idx) => {
    const el = document.createElement("div");
    el.className = "fav-particle";
    const rad = (p.angle * Math.PI) / 180;
    el.style.setProperty("--dx", `${(Math.cos(rad) * p.dist).toFixed(1)}px`);
    el.style.setProperty("--dy", `${(Math.sin(rad) * p.dist).toFixed(1)}px`);
    el.style.setProperty("--rot", `${p.rot}deg`);
    el.style.color = p.col;
    el.style.animationDelay = `${idx * 22}ms`;
    el.innerHTML = BURST_SVGS[p.svg];
    ui.favBurst.append(el);
    setTimeout(() => el.remove(), 860);
  });
}

function renderFavoriteUI() {
  const isFav = Boolean(current && favorites.has(current.src));
  ui.vinylFavPip.classList.toggle("on", isFav);
  ui.linerFav.setAttribute("aria-pressed", String(isFav));
  ui.linerFavLabel.textContent = isFav ? "Favorited" : "Favorite";
  ui.linerFav.disabled = !current;
}

function toggleFavorite(track = current) {
  if (!track) { toast("Play a track to favorite it"); return; }
  const adding = !favorites.has(track.src);
  if (adding) favorites.add(track.src);
  else favorites.delete(track.src);
  store.set("favorites", [...favorites]);

  ui.vinylSpring.classList.remove("fav-pop");
  void ui.vinylSpring.offsetWidth;
  ui.vinylSpring.classList.add("fav-pop");
  if (adding) burstFavoriteShapes();
  playFavChime(adding);

  if (station === FAVS) {
    queue = queue.filter((t) => favorites.has(t.src));
    if (!favoriteTracks().length) {
      station = ALL;
      store.set("station", ALL);
      renderStationPill();
    }
  }
  renderFavoriteUI();
  if (ui.liner.open) renderLiner();
  toast(adding ? `Saved to Favorites (${favoriteTracks().length})` : "Removed from Favorites");
}

let linerTab = "upnext";

function trackLead(albumName) {
  const cover = coverFor(albumName);
  const s = document.createElement("span");
  if (cover) {
    s.className = "album-thumb";
    s.style.backgroundImage = `url("${cover}")`;
  } else {
    s.className = "dot";
    s.style.setProperty("--c", colorFor(albumName));
  }
  return s;
}

function renderLiner() {
  const t = current;
  ui.linerTitle.textContent = t ? t.title : "Lofi";
  ui.linerArtist.textContent = t ? (t.artist || t.album) : "Press play to start listening";
  ui.linerAlbum.textContent = t ? t.album : "";
  ui.linerAlbum.hidden = !t;
  const cover = t ? coverFor(t.album) : null;
  ui.linerArt.hidden = !cover;
  if (cover && ui.linerArt.getAttribute("src") !== cover) ui.linerArt.src = cover;
  renderFavoriteUI();

  ui.tabUpnext.classList.toggle("active", linerTab === "upnext");
  ui.tabUpnext.setAttribute("aria-selected", String(linerTab === "upnext"));
  ui.tabRecent.classList.toggle("active", linerTab === "recent");
  ui.tabRecent.setAttribute("aria-selected", String(linerTab === "recent"));

  let items = [];
  if (linerTab === "upnext") {
    ensureQueue(4);
    items = queue.slice(0, 4).map((tr, idx) => ({ track: tr, queueIdx: idx }));
  } else {
    items = history.slice(-10).reverse().map((tr) => ({ track: tr, queueIdx: -1 }));
  }

  ui.linerEmpty.hidden = items.length > 0;
  if (!items.length) {
    ui.linerEmpty.textContent = linerTab === "upnext" ? "No upcoming tracks in this station." : "No recently played tracks yet.";
  }

  ui.linerList.replaceChildren(...items.map(({ track, queueIdx }) => {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    const info = document.createElement("span");
    info.className = "liner-track-info";
    const tt = document.createElement("span");
    tt.className = "liner-track-title";
    tt.textContent = track.title;
    const sub = document.createElement("span");
    sub.className = "liner-track-sub";
    sub.textContent = track.artist ? `${track.artist} · ${track.album}` : track.album;
    info.append(tt, sub);
    const mark = document.createElement("span");
    mark.className = "liner-fav-mark";
    mark.textContent = favorites.has(track.src) ? "♥" : "";
    b.append(trackLead(track.album), info, mark);
    b.addEventListener("click", () => {
      if (busy) return; // a track is still loading; start() would ignore this one
      if (queueIdx >= 0) queue.splice(queueIdx, 1);
      ui.liner.close();
      if (!playing) setPlaying(true);
      start(track, { crossfade: true });
    });
    li.append(b);
    return li;
  }));
}

function openLiner() {
  if (!albums.length) return;
  renderLiner();
  if (!ui.liner.open) ui.liner.showModal();
  wake();
}

ui.linerFav.addEventListener("click", () => toggleFavorite());
[ui.tabUpnext, ui.tabRecent].forEach((btn) => btn.addEventListener("click", () => {
  linerTab = btn.dataset.tab;
  renderLiner();
}));
ui.liner.addEventListener("close", wake);
ui.liner.addEventListener("click", (e) => { if (e.target === ui.liner) ui.liner.close(); });
ui.now.addEventListener("click", openLiner);

// Vinyl pointer gestures: swipe left/right to skip, double-tap to Favorite, single-tap for Liner Note.
let dragStartX = 0;
let dragDX = 0;
let lastVinylTap = 0;
let singleTapTimer = null;
const DOUBLE_TAP_MS = 260; // one window for both, so a tap never opens the liner and favorites

ui.vinylStage.addEventListener("pointerdown", (e) => {
  // Respect zen wake-on-first-tap and ignore gestures while library is still loading.
  if (document.body.classList.contains("hud-soft") || ui.play.disabled || performance.now() <= swallowClickUntil) return;
  isDraggingVinyl = true;
  dragStartX = e.clientX;
  dragDX = 0;
  ui.vinylDrag.classList.remove("spring-back");
  try { ui.vinylStage.setPointerCapture(e.pointerId); } catch { /* synthetic or ended pointer */ }
  updateTonearm();
});

ui.vinylStage.addEventListener("pointermove", (e) => {
  if (!isDraggingVinyl) return;
  dragDX = e.clientX - dragStartX;
  const rot = dragDX * 0.22;
  const lift = Math.min(18, Math.abs(dragDX) * 0.14);
  ui.vinylDrag.style.transform = `translate(${dragDX}px, ${-lift}px) rotate(${rot}deg)`;
  ui.vinylDrag.style.opacity = String(Math.max(0.35, 1 - Math.abs(dragDX) / 220));
});

function finishVinylDrag(cancelled = false) {
  if (!isDraggingVinyl) return;
  isDraggingVinyl = false;
  updateTonearm();
  if (!cancelled && Math.abs(dragDX) > 48) {
    clearTimeout(singleTapTimer);
    const swipeRight = dragDX > 0;
    ui.vinylDrag.classList.add("spring-back");
    ui.vinylDrag.style.transform = `translate(${swipeRight ? 170 : -170}px, -36px) rotate(${swipeRight ? 40 : -40}deg) scale(0.72)`;
    ui.vinylDrag.style.opacity = "0";
    setTimeout(() => {
      ui.vinylDrag.classList.remove("spring-back");
      ui.vinylDrag.style.transform = "";
      ui.vinylDrag.style.opacity = "1";
      if (swipeRight) previous();
      else { if (!playing) setPlaying(true); advance({ crossfade: true }); }
    }, 180);
  } else if (!cancelled && Math.abs(dragDX) < 8) {
    ui.vinylDrag.style.transform = "";
    ui.vinylDrag.style.opacity = "1";
    const now = performance.now();
    if (now - lastVinylTap < DOUBLE_TAP_MS) {
      clearTimeout(singleTapTimer);
      lastVinylTap = 0;
      toggleFavorite();
    } else {
      lastVinylTap = now;
      singleTapTimer = setTimeout(openLiner, DOUBLE_TAP_MS);
    }
  } else {
    ui.vinylDrag.classList.add("spring-back");
    ui.vinylDrag.style.transform = "";
    ui.vinylDrag.style.opacity = "1";
  }
}

ui.vinylStage.addEventListener("pointerup", () => finishVinylDrag(false));
ui.vinylStage.addEventListener("pointercancel", () => finishVinylDrag(true));
ui.vinylStage.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openLiner(); }
});

/** The vinyl cover art, the blurred backdrop when video is off, and live color extraction. */
function showCover(src, fallbackHex) {
  document.documentElement.style.setProperty("--cover", src ? `url("${src}")` : "none");
  document.body.classList.toggle("has-cover", Boolean(src));
  ui.cover.hidden = !src;
  if (!src) {
    applyTonalScheme(hexToSeed(fallbackHex));
    return;
  }
  if (seedCache.has(src)) {
    applyTonalScheme(seedCache.get(src));
  } else {
    // Immediate tint from config while cover loads, then refine from real pixels.
    applyTonalScheme(hexToSeed(fallbackHex));
  }
  const onLoad = () => {
    if (ui.cover.getAttribute("src") === src) applyTonalScheme(extractCoverSeed(ui.cover, src, fallbackHex));
  };
  if (ui.cover.getAttribute("src") !== src) {
    ui.cover.onload = onLoad;
    ui.cover.src = src;
  } else if (ui.cover.complete && ui.cover.naturalWidth) {
    onLoad();
  }
}

// ---------------------------------------------------------------- stations ---

function stationLabel(choice) {
  if (choice === ALL) return "Shuffle everything";
  if (choice === FAVS) return "Favorites";
  return choice;
}

function renderStationPill() {
  ui.stationName.textContent = stationLabel(station);
  const dot = ui.station.querySelector(".split-dot");
  dot.classList.toggle("all", station === ALL);
}

function listItem({ label, meta, current: isCurrent, lead, onPick }) {
  const li = document.createElement("li");
  const b = document.createElement("button");
  b.type = "button";
  b.setAttribute("aria-current", String(isCurrent));
  const name = document.createElement("span");
  name.textContent = label;
  const count = document.createElement("span");
  count.className = "count";
  count.textContent = meta;
  b.append(lead, name, count);
  b.addEventListener("click", () => { onPick(); ui.picker.close(); });
  li.append(b);
  return li;
}

function renderPicker() {
  const total = albums.reduce((n, a) => n + a.tracks.length, 0);
  const dot = (color, all = false) => {
    const s = document.createElement("span");
    s.className = all ? "dot all" : "dot";
    if (color) s.style.setProperty("--c", color);
    return s;
  };
  // Album art when there is some, otherwise the album's colour dot.
  const art = (a) => {
    if (!a.cover) return dot(colorFor(a.name));
    const s = document.createElement("span");
    s.className = "album-thumb";
    s.style.backgroundImage = `url("${a.cover}")`;
    return s;
  };
  const favCount = favoriteTracks().length;
  const favLead = () => {
    const s = document.createElement("span");
    s.className = "dot fav";
    s.innerHTML = BURST_SVGS[0];
    return s;
  };
  ui.stationList.replaceChildren(
    listItem({ label: "Shuffle everything", meta: `${total}`, current: station === ALL, lead: dot(null, true), onPick: () => pickStation(ALL) }),
    ...(favCount ? [listItem({ label: "Favorites", meta: `${favCount}`, current: station === FAVS, lead: favLead(), onPick: () => pickStation(FAVS) })] : []),
    ...albums.map((a) => listItem({
      label: a.name, meta: `${a.tracks.length}`, current: station === a.name,
      lead: art(a), onPick: () => pickStation(a.name),
    })),
  );

  const many = scenes.length > 1;
  ui.sceneH.hidden = ui.sceneList.hidden = !many;
  if (!many) return;
  const thumb = (poster) => {
    const s = document.createElement("span");
    s.className = "scene-thumb";
    if (poster) s.style.backgroundImage = `url("${poster}")`;
    return s;
  };
  ui.sceneList.replaceChildren(
    listItem({ label: "Shuffle all scenes", meta: `${scenes.length}`, current: sceneChoice === AUTO, lead: thumb(currentPoster()), onPick: () => pickScene(AUTO) }),
    ...scenes.map((s) => listItem({ label: s.label, meta: "", current: sceneChoice === s.id, lead: thumb(s.poster), onPick: () => pickScene(s.id) })),
  );
}

function pickStation(choice) {
  if (choice === station) return;
  station = choice;
  store.set("station", station);
  queue = [];
  renderStationPill();
  if (playing) advance({ crossfade: true });
  else if (station !== ALL && station !== FAVS) showCover(coverFor(station), colorFor(station));
  else applyTonalScheme(hexToSeed(config.defaultColor));
  toast(stationLabel(station));
}

function cycleStation() {
  if (!albums.length) return;
  const choices = [ALL, ...(favoriteTracks().length ? [FAVS] : []), ...albums.map((a) => a.name)];
  pickStation(choices[(choices.indexOf(station) + 1) % choices.length]);
}

ui.station.addEventListener("click", () => {
  renderPicker();
  ui.picker.showModal();
  ui.station.classList.add("open");
  ui.station.setAttribute("aria-expanded", "true");
  ui.picker.querySelector('[aria-current="true"]')?.focus();
  wake();
});
ui.picker.addEventListener("close", () => {
  ui.station.classList.remove("open");
  ui.station.setAttribute("aria-expanded", "false");
  wake();
});
// Clicking outside the sheet (on the dialog's backdrop) closes it.
ui.picker.addEventListener("click", (e) => { if (e.target === ui.picker) ui.picker.close(); });

// ------------------------------------------------------------------ scenes ---

let videoOn = store.get("video", !reducedMotion);

// Each part remembers its scene's poster (for the video-off backdrop and lock screen).
const posterOf = new Map();
const sceneLabelOf = new Map();

/** The parts to shuffle: one pinned scene, or every part of every scene. */
function currentPool() {
  const pinned = sceneChoice !== AUTO && scenes.find((s) => s.id === sceneChoice);
  const chosen = pinned ? [pinned] : scenes;
  return { id: pinned ? pinned.id : AUTO, parts: chosen.flatMap((s) => s.parts) };
}

function currentPoster() {
  const src = screens[shown]?.dataset.src;
  return (src && posterOf.get(src)) || scenes.find((s) => s.poster)?.poster || null;
}

function setPoster() {
  const poster = currentPoster();
  document.documentElement.style.setProperty("--poster", poster ? `url("${poster}")` : "none");
  const src = screens[shown]?.dataset.src;
  const label = (src && sceneLabelOf.get(src))
    || (sceneChoice !== AUTO ? scenes.find((s) => s.id === sceneChoice)?.label : scenes[0]?.label)
    || "";
  ui.sceneBadge.textContent = label;
  ui.sceneBadge.hidden = !label;
}

function pickScene(id) {
  sceneChoice = id;
  store.set("scene", id);
  applyScene();
  const label = id === AUTO ? "Shuffle all scenes" : scenes.find((s) => s.id === id)?.label;
  if (label) toast(label);
}

function cycleScene() {
  if (scenes.length < 2) return;
  const choices = [AUTO, ...scenes.map((s) => s.id)];
  pickScene(choices[(choices.indexOf(sceneChoice) + 1) % choices.length]);
}

ui.sceneCycle.addEventListener("click", cycleScene);

// Two <video> screens: one visible, the other empty until it preloads the next
// random part shortly before it's needed.
const screens = [...document.querySelectorAll(".bgv")];
const PART_FADE_S = 1.5;
const PRELOAD_S = 30;
let shown = 0;
let pool = null;
let partQueue = [];
let swapping = false;
let pendingSrc = null; // a swap asked for while another was still starting
let needsSwap = false; // the scene changed while the video was off or hidden
// Data Saver (Android/Chrome) means: don't stream new parts, just loop one.
const saveData = navigator.connection?.saveData === true;
const loopOnly = () => saveData || (pool?.parts.length ?? 0) < 2;
const videoActive = () => videoOn && !document.hidden;

function nextPart() {
  if (!partQueue.length) {
    partQueue = pool.parts.slice();
    for (let i = partQueue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [partQueue[i], partQueue[j]] = [partQueue[j], partQueue[i]];
    }
    if (partQueue.length > 1 && partQueue[0] === screens[shown].dataset.src) partQueue.push(partQueue.shift());
  }
  return partQueue.shift();
}

function load(screen, src) {
  if (screen.dataset.src === src) return;
  screen.dataset.src = src;
  screen.src = src;
}

/** Drop a screen's video so the browser stops buffering it and frees the memory. */
function unload(screen) {
  if (!screen.dataset.src) return;
  delete screen.dataset.src;
  screen.pause();
  screen.removeAttribute("src");
  screen.load();
}

async function swapTo(src) {
  if (!src) return;
  if (swapping) { pendingSrc = src; return; }
  swapping = true;
  const incoming = screens[1 - shown];
  const outgoing = screens[shown];
  load(incoming, src);
  incoming.currentTime = 0;
  incoming.loop = loopOnly();
  try { if (videoActive()) await incoming.play(); } catch { /* shows the poster backdrop instead */ }
  incoming.classList.add("on");
  outgoing.classList.remove("on");
  shown = 1 - shown;
  swapping = false;
  setPoster();
  // Once the crossfade is done, empty the old screen. The next part loads near the end.
  setTimeout(() => { if (outgoing !== screens[shown]) unload(outgoing); }, PART_FADE_S * 1000 + 200);
  if (pendingSrc) {
    const next = pendingSrc;
    pendingSrc = null;
    swapTo(next);
  }
}

screens.forEach((v) => {
  const advanceIfDue = () => {
    if (v !== screens[shown] || loopOnly() || swapping || !v.duration) return;
    const left = v.duration - v.currentTime;
    const spare = screens[1 - shown];
    if (v.ended || left <= PART_FADE_S) swapTo(spare.dataset.src || nextPart());
    else if (left <= PRELOAD_S && !spare.dataset.src) load(spare, nextPart());
  };
  v.addEventListener("timeupdate", advanceIfDue);
  v.addEventListener("ended", advanceIfDue);
  v.addEventListener("error", () => {
    if (v === screens[shown] && v.dataset.src) setTimeout(() => { if (!loopOnly()) swapTo(nextPart()); }, 2000);
  });
});

function applyScene() {
  scenes.forEach((s) => s.parts.forEach((p) => {
    posterOf.set(p, s.poster);
    sceneLabelOf.set(p, s.label);
  }));
  const next = currentPool();
  setPoster();
  if (next.parts.length && next.id !== pool?.id) {
    pool = next;
    partQueue = [];
    if (!swapping) unload(screens[1 - shown]);
    // Don't download anything while the video is off; start the new scene when it's shown.
    if (videoActive()) swapTo(nextPart());
    else needsSwap = true;
  }
  applyVideo();
}

function applyVideo() {
  document.body.classList.toggle("no-video", !videoOn);
  ui.videoToggle.classList.toggle("active", videoOn);
  ui.videoToggle.setAttribute("aria-pressed", String(videoOn));
  ui.videoToggle.setAttribute("aria-label", videoOn ? "Turn background video off" : "Turn background video on");
  if (!videoActive()) { screens.forEach((v) => v.pause()); return; }
  if (swapping) return; // swapTo() is already starting the incoming part
  if (needsSwap) {
    needsSwap = false;
    swapTo(nextPart());
    return;
  }
  const visible = screens[shown];
  screens.forEach((v) => { if (v !== visible) v.pause(); });
  if (visible.dataset.src) {
    visible.loop = loopOnly();
    visible.play().catch(() => {});
  }
}

function toggleVideo() {
  videoOn = !videoOn;
  store.set("video", videoOn);
  applyVideo();
  toast(videoOn ? "Video on" : "Video off");
}

ui.videoToggle.addEventListener("click", toggleVideo);
// Don't spend battery or data on a video nobody can see.
document.addEventListener("visibilitychange", applyVideo);

// ------------------------------------------------------------ soften hud ---

let softenTimer;

function enterSoften() {
  if (!playing || isModalOpen()) return;
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  document.body.classList.add("hud-soft");
}

function wake() {
  clearTimeout(softenTimer);
  document.body.classList.remove("hud-soft");
  if (playing && !isModalOpen()) {
    softenTimer = setTimeout(enterSoften, (config.zenAfterSeconds ?? 7) * 1000);
  }
}

function toggleSoften() {
  if (document.body.classList.contains("hud-soft")) wake();
  else {
    clearTimeout(softenTimer);
    if (playing) enterSoften();
    else toast("Soften HUD starts while music plays");
  }
}

let lastPointer = "";
["pointermove", "pointerdown", "touchstart", "wheel"].forEach((type) => {
  document.addEventListener(type, (e) => {
    if (type === "pointermove") {
      // ignore synthetic zero-distance moves some browsers fire after layout changes
      const key = `${e.screenX},${e.screenY}`;
      if (key === lastPointer) return;
      lastPointer = key;
    }
    // A tap on the faded HUD only wakes it. On touch screens the click arrives after the
    // HUD is back, so swallow it rather than relying on pointer-events alone.
    if ((type === "pointerdown" || type === "touchstart") && document.body.classList.contains("hud-soft")) {
      swallowClickUntil = performance.now() + 700;
    }
    wake();
  }, { passive: true });
});
let swallowClickUntil = 0;
document.addEventListener("click", (e) => {
  if (performance.now() > swallowClickUntil) return;
  swallowClickUntil = 0;
  e.preventDefault();
  e.stopPropagation();
}, true);

function tickClock() {
  ui.clock.textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: false });
  if (themeMode === "auto") applyTonalScheme(currentSeed);
}
tickClock();
setInterval(tickClock, 10_000);

// ------------------------------------------------------------------- toast ---

let toastTimer;
function toast(content, ms = 1800) {
  ui.toast.replaceChildren();
  if (typeof content === "string") ui.toast.textContent = content;
  else ui.toast.append(content);
  ui.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove("show"), ms);
}

function showShortcuts() {
  const frag = document.createDocumentFragment();
  const keys = [
    ["Space", "play"], ["N", "next"], ["←", "prev"], ["S", "station"], ["L", "favorite"], ["Q", "queue"],
    ["↑↓", "volume"], ["M", "mute"], ["X", "vinyl sfx"], ["T", "theme"], ["V", "video"], ["F", "fullscreen"], ["Z", "soften"],
  ];
  keys.forEach(([k, label], i) => {
    const kbd = document.createElement("kbd");
    kbd.textContent = k;
    frag.append(kbd, `${label}${i < keys.length - 1 ? "  ·  " : ""}`);
  });
  toast(frag, 4800);
}

// -------------------------------------------------------------- shortcuts ---

function toggleFullscreen() {
  const el = document.documentElement;
  if (document.fullscreenElement) document.exitFullscreen?.();
  else if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
  else toast("Fullscreen isn't available here");
}

ui.play.addEventListener("click", togglePlay);
ui.next.addEventListener("click", () => { if (!playing) setPlaying(true); advance({ crossfade: true }); });
ui.prev.addEventListener("click", previous);
ui.mute.addEventListener("click", toggleMute);
ui.vol.addEventListener("input", () => setMaster(Number(ui.vol.value) / 100));

document.addEventListener("keydown", (e) => {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  // Z decides for itself whether to wake or soften; waking first would always re-soften.
  if (key !== "z" || e.metaKey || e.ctrlKey || e.altKey) wake();
  if (isModalOpen() || e.metaKey || e.ctrlKey || e.altKey) return;
  const onRange = e.target instanceof HTMLInputElement && e.target.type === "range";
  const onButton = e.target instanceof HTMLButtonElement;

  const actions = {
    " ": () => !onButton && togglePlay(),
    n: () => ui.next.click(),
    ArrowRight: () => !onRange && ui.next.click(),
    p: previous,
    ArrowLeft: () => !onRange && previous(),
    s: cycleStation,
    l: () => toggleFavorite(),
    q: openLiner,
    ArrowUp: () => !onRange && canFade && setMaster(master + 0.05, { announce: true }),
    ArrowDown: () => !onRange && canFade && setMaster(master - 0.05, { announce: true }),
    m: toggleMute,
    x: toggleSfx,
    t: cycleTheme,
    v: toggleVideo,
    f: toggleFullscreen,
    z: toggleSoften,
    "?": showShortcuts,
  };
  const action = actions[key];
  if (!action) return;
  if (key === " " && onButton) return; // let the focused button handle Space
  if (key.startsWith("Arrow") && onRange) return;
  e.preventDefault();
  action();
});

if ("mediaSession" in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler("play", play);
  ms.setActionHandler("pause", pause);
  ms.setActionHandler("nexttrack", () => { if (!playing) setPlaying(true); advance(); });
  ms.setActionHandler("previoustrack", previous);
}

// -------------------------------------------------------------------- boot ---

async function boot() {
  ui.volume.hidden = false;
  ui.vol.hidden = !canFade;
  renderVolume();
  renderSfxToggle();
  applyTonalScheme(hexToSeed(config.defaultColor));
  drawWave(0, 0, 0);
  try {
    const [cfg, lib, sc] = await Promise.all([
      fetch("/config.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      loadLibrary(),
      loadScenes(),
    ]);
    config = { ...config, ...cfg };
    albums = lib;
    // Optional friendly names from config.json; otherwise the folder name, title-cased.
    scenes = sc.map((s) => ({ ...s, label: config.scenes?.[s.id] || s.label }))
      .sort((a, b) => a.label.localeCompare(b.label));
    if (station === FAVS && !favoriteTracks().length) station = ALL;
    else if (station !== ALL && station !== FAVS && !albums.some((a) => a.name === station)) station = ALL;
    if (sceneChoice !== AUTO && !scenes.some((s) => s.id === sceneChoice)) sceneChoice = AUTO;
    ui.sceneCycle.hidden = scenes.length < 2;
    renderStationPill();
    applyScene();
    if (station !== ALL && station !== FAVS) showCover(coverFor(station), colorFor(station));
    else applyTonalScheme(hexToSeed(config.defaultColor));
    renderFavoriteUI();
    if (!albums.length) { setStatus("No music found on the Pi."); return; }
    ui.station.disabled = ui.play.disabled = ui.next.disabled = ui.prev.disabled = false;
    setStatus("");
  } catch (err) {
    console.error(err);
    setStatus("Can't reach the Pi. Retrying…");
    setTimeout(boot, 5000);
  }
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
boot();
