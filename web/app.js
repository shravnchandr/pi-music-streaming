// Lofi player: shuffles albums served by Caddy from /music/, crossfades where
// the browser allows it, and shuffles parts of a scene from /video/ behind everything.

const CROSSFADE_S = 4;
const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|opus|flac|wav)$/i;
const VIDEO_EXT = /\.(mp4|webm)$/i;
const ALL = "__all__";
const NYC = "__nyc__";
const FAVS = "__favs__";
const AUTO = "__auto__";

const $ = (id) => document.getElementById(id);
const ui = {
  station: $("station"), stationName: $("station-name"), picker: $("picker"),
  stationList: $("station-list"), sceneH: $("scene-h"), sceneList: $("scene-list"),
  sfxToggle: $("sfx-toggle"), weatherBadge: $("weather-badge"), sceneBadge: $("scene-badge"),
  standbyTime: $("standby-time"), standbyDate: $("standby-date"),
  standbyMeta: $("standby-meta"), standbyTrack: $("standby-track"),
  standbyTimer: $("standby-timer"), standbyTimerLabel: $("standby-timer-label"), standbyTimerTime: $("standby-timer-time"),
  postcard: $("postcard"), postcardScene: $("postcard-scene"),
  xfadePill: $("xfade-pill"), xfadeSvg: $("xfade-svg"), xfadePath: $("xfade-path"), xfadeLabel: $("xfade-label"),
  vinylStage: $("vinyl-stage"), vinylGlow: $("vinyl-glow"), vinylDrag: $("vinyl-drag"), vinylSpring: $("vinyl-spring"),
  vinylFavPip: $("vinyl-fav-pip"), favBurst: $("fav-burst"), tonearmPivot: $("tonearm-pivot"),
  now: $("now"), cover: $("cover"), title: $("title"), favBtn: $("fav-btn"), artist: $("artist"),
  prev: $("prev"), play: $("play"), next: $("next"),
  seek: $("seek"), progTrack: $("prog-track"), elapsed: $("elapsed"), duration: $("duration"),
  repeatBadge: $("repeat-badge"),
  mute: $("mute"), status: $("status"), videoToggle: $("video-toggle"),
  clock: $("clock"), toast: $("toast"),
  liner: $("liner"), linerArt: $("liner-art"), linerTitle: $("liner-title"),
  linerArtist: $("liner-artist"), linerAlbum: $("liner-album"),
  linerFav: $("liner-fav"), linerFavLabel: $("liner-fav-label"),
  linerRepeat: $("liner-repeat"), linerReshuffle: $("liner-reshuffle"),
  linerList: $("liner-list"), linerEmpty: $("liner-empty"),
  tabUpnext: $("tab-upnext"), tabRecent: $("tab-recent"),
  ambientBtn: $("ambient-btn"), ambientCount: $("ambient-count"),
  ambientDialog: $("ambient-dialog"), ambientSource: $("ambient-source"),
  ambientPower: $("ambient-power"), ambientClear: $("ambient-clear"), ambientSliders: $("ambient-sliders"),
  timerBtn: $("timer-btn"), timerDialog: $("timer-dialog"),
  shortcutsDialog: $("shortcuts-dialog"), shortcutsClose: $("shortcuts-close"),
  fabWrap: $("fab-wrap"), timerReadout: $("timer-readout"),
  tabFocus: $("tab-focus"), tabSleep: $("tab-sleep"),
  panelFocus: $("panel-focus"), panelSleep: $("panel-sleep"),
  focusClock: $("focus-clock"), focusPhase: $("focus-phase"), focusDots: $("focus-dots"),
  focusToggle: $("focus-toggle"), focusExtend: $("focus-extend"), focusReset: $("focus-reset"),
  focusPauseBreak: $("focus-pause-break"),
  sleepClock: $("sleep-clock"), sleepPhase: $("sleep-phase"),
  sleepToggle: $("sleep-toggle"), sleepExtend: $("sleep-extend"),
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
// playing at full volume), so detect it by name: no crossfades there.
// `muted` does work on iOS, so mute is available everywhere.
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1); // iPadOS reports as a Mac
const canFade = !isIOS && (() => { const a = new Audio(); a.volume = 0.5; return a.volume === 0.5; })();
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

let config = { albums: {}, defaultColor: "#f4c98b", zenAfterSeconds: 7, weather: true };
const colorFor = (album) => config.albums?.[album]?.color ?? config.defaultColor;

// ------------------------------------------------------------------ theme ---

let currentSeed = { h: 32, s: 72 };
let lastLightMode = null;
const seedCache = new Map();
const metaTheme = document.querySelector('meta[name="theme-color"]');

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
  const light = isNycDaytime();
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
  lastLightMode = light;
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

function versionedPath(item) {
  if (!item) return null;
  const ver = item.mod_time || item.size;
  return ver ? `${item.path}?v=${encodeURIComponent(String(ver))}` : item.path;
}

async function loadLibrary() {
  const dirs = (await listDir("/music/")).filter((i) => i.is_dir);
  const albums = await Promise.all(dirs.map(async (d) => {
    const dirPath = d.path.endsWith("/") ? d.path : `${d.path}/`;
    const files = (await listDir(dirPath)).filter((f) => !f.is_dir);
    const name = d.name.normalize("NFC");
    // Cache-bust cover.jpg by mtime/size; leave track src untouched so saved Favorites keys stay stable.
    const cover = versionedPath(files.find((f) => /^cover\.(jpe?g|png|webp)$/i.test(f.name)));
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
    const folders = (await Promise.all(items.filter((i) => i.is_dir).map(async (d) => {
      try {
        const files = await listDir(d.path.endsWith("/") ? d.path : `${d.path}/`);
        const parts = files.filter((f) => !f.is_dir && VIDEO_EXT.test(f.name)).map((f) => f.path).sort();
        const poster = versionedPath(files.find((f) => /^poster\.(jpe?g|png|webp)$/i.test(f.name)));
        return { id: d.name, label: label(d.name), parts, poster };
      } catch {
        return null; // isolate a single unreadable scene folder instead of hiding all scenes
      }
    }))).filter(Boolean);
    const loose = items.filter((i) => !i.is_dir && VIDEO_EXT.test(i.name)).map((v) => {
      const id = v.name.replace(VIDEO_EXT, "");
      return { id, label: label(id), parts: [v.path], poster: versionedPath(byName.get(`${id}.jpg`)) };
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

const isModalOpen = () => ui.picker.open || ui.liner.open || ui.ambientDialog.open || ui.timerDialog.open || ui.shortcutsDialog.open;

function favoriteTracks() {
  return albums.flatMap((a) => a.tracks).filter((t) => favorites.has(t.src));
}

function tracksFor(choice) {
  if (choice === ALL) return albums.flatMap((a) => a.tracks);
  if (choice === NYC) return nycMoodAlbums().flatMap((a) => a.tracks);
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

let muted = store.get("muted", false);
let sleepScale = 1; // 1 -> 0 during the final 2 minutes of a sleep timer

const decks = canFade ? [new Audio(), new Audio()] : [new Audio()];
decks.forEach((d) => { d.preload = "auto"; d.level = 1; });
let active = 0;
const deck = () => decks[active];
const fadeTimers = new Map();
const fadeGen = new Map(); // incremented on every fade/cancel so a superseded fade-out never calls stopDeck()

function cancelFade(d) {
  clearInterval(fadeTimers.get(d));
  fadeTimers.delete(d);
  fadeGen.set(d, (fadeGen.get(d) || 0) + 1);
}

function applyVolume(d) {
  d.muted = muted;
  if (canFade) d.volume = Math.max(0, Math.min(1, d.level * sleepScale));
}

function toggleMute() {
  muted = !muted;
  store.set("muted", muted);
  decks.forEach(applyVolume);
  syncAmbientAll();
  renderMute();
  toast(muted ? "Muted" : "Unmuted");
}

function renderMute() {
  ui.mute.setAttribute("aria-pressed", String(muted));
  ui.mute.setAttribute("aria-label", muted ? "Unmute" : "Mute");
}

/** Equal-power fade: sin/cos curves keep perceived loudness steady mid-crossfade. */
function fade(d, direction, seconds) {
  cancelFade(d);
  const gen = fadeGen.get(d);
  return new Promise((resolve) => {
    const from = d.level;
    const start = performance.now();
    const timer = setInterval(() => {
      if (fadeGen.get(d) !== gen) { clearInterval(timer); resolve(false); return; }
      const t = Math.min(1, (performance.now() - start) / (seconds * 1000));
      d.level = direction === "in"
        ? from + (1 - from) * Math.sin((t * Math.PI) / 2)
        : from * Math.cos((t * Math.PI) / 2);
      applyVolume(d);
      if (t >= 1) { clearInterval(timer); fadeTimers.delete(d); resolve(true); }
    }, 40);
    fadeTimers.set(d, timer);
  });
}

function stopDeck(d) {
  cancelFade(d);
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
let audioSuspendTimer = null;

function ensureAudioCtx() {
  clearTimeout(audioSuspendTimer);
  audioSuspendTimer = null;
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

/** Suspend the AudioContext shortly after pausing when no ambient or SFX audio needs it. */
function scheduleAudioSuspend(delayMs = 350) {
  clearTimeout(audioSuspendTimer);
  if (!audioCtx || audioCtx.state !== "running") return;
  audioSuspendTimer = setTimeout(() => {
    audioSuspendTimer = null;
    if (audioCtx && audioCtx.state === "running" && !playing && !ambientAudition && ambientNodes.size === 0) {
      audioCtx.suspend().catch(() => {});
    }
  }, delayMs);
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
  if (analyser && freqData && !muted) {
    analyser.getByteFrequencyData(freqData);
    // Bins 0..3 cover ~0..680 Hz at 44.1/48 kHz (kick + bassline).
    const avg = (freqData[0] + freqData[1] + freqData[2] + freqData[3]) / (4 * 255);
    if (avg > 0.005) return Math.min(1, avg * 1.15);
  }
  if (muted) return 0.14;
  // Subtle ~88 BPM lofi pulse fallback on iOS or quiet track intros.
  const beat = Math.pow(Math.max(0, Math.sin(haloPhase * 0.46)), 6);
  return 0.16 + beat * 0.36;
}

/** Warm vinyl needle-drop: soft stylus thump + brief band-limited LP crackle. */
function playNeedleDrop() {
  if (!sfxOn || muted) return;
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(108, now);
  osc.frequency.exponentialRampToValueAtTime(38, now + 0.09);
  g.gain.setValueAtTime(0.14, now);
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
  cg.gain.value = 0.18;
  src.connect(bp).connect(cg).connect(ctx.destination);
  src.start(now);
  if (!playing) scheduleAudioSuspend(450);
}

/** Soft two-note warm chime when favoriting or unfavoriting a track. */
function playFavChime(added) {
  if (!sfxOn || muted) return;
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
    g.gain.linearRampToValueAtTime(0.085, now + idx * 0.06 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.06 + 0.22);
    o.connect(g).connect(ctx.destination);
    o.start(now + idx * 0.06);
    o.stop(now + idx * 0.06 + 0.24);
  });
  if (!playing) scheduleAudioSuspend(450);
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
let errorRetryTimer = null;
let busy = false;
let pendingAdvance = null; // station switch asked for while another track was still loading

/** Resolves true once the track is shown as current. `requeue: false` leaves the queue to the caller. */
async function start(track, { crossfade = false, record = true, auto = false, requeue = true } = {}) {
  if (busy) return;
  if (!track) {
    setPlaying(false);
    setStatus("No music found on the Pi.");
    return;
  }
  busy = true;
  clearTimeout(errorRetryTimer);
  errorRetryTimer = null;
  let loadTimer = null;
  let showedLoading = false;
  let committed = false;
  try {
    const outgoing = deck();
    const useFade = crossfade && decks.length === 2 && !outgoing.paused;
    const incoming = useFade ? decks[1 - active] : outgoing;

    // Cancel any leftover fade-out on the reused incoming deck before loading the new track.
    cancelFade(incoming);

    // Only move history and the UI once the track actually plays.
    const commit = () => {
      if (record && current) {
        history.push(current);
        if (history.length > 100) history.shift();
      }
      current = track;
      store.set("lastTrack", track.src);
      showTrack(track, { auto });
      committed = true;
    };

    incoming.src = track.src;
    incoming.level = useFade ? 0 : 1;
    applyVolume(incoming);
    ensureAnalyser();
    loadTimer = setTimeout(() => { showedLoading = true; showActivity("Loading…"); }, 350);
    try {
      await incoming.play();
    } catch (err) {
      // Autoplay blocked, or the user paused while it loaded (AbortError). On the active
      // deck the track is loaded, so show it and let Play start it; on the other deck,
      // keep it for next time.
      if (err?.name === "NotAllowedError" || (err?.name === "AbortError" && !playing)) {
        if (incoming === deck()) commit();
        else { stopDeck(incoming); if (requeue) queue.unshift(track); }
      }
      throw err;
    } finally {
      clearTimeout(loadTimer);
    }

    // If the user paused while incoming.play() was pending, don't resume audio in a paused UI.
    if (!playing) {
      if (useFade) { stopDeck(incoming); if (requeue) queue.unshift(track); }
      else { incoming.pause(); commit(); }
      if (showedLoading) hideActivity();
      return committed;
    }

    commit();
    errorStreak = 0;
    setStatus("");

    if (useFade) {
      active = 1 - active;
      showActivity("Crossfading…", CROSSFADE_S * 1000);
      fade(incoming, "in", CROSSFADE_S);
      fade(outgoing, "out", CROSSFADE_S).then((finished) => {
        if (finished && outgoing !== deck()) stopDeck(outgoing);
      });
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
    if (pendingAdvance) {
      const next = pendingAdvance;
      pendingAdvance = null;
      if (playing) advance(next);
    }
  }
  return committed;
}

// Check `busy` before taking from the queue so a skip mid-transition never drops a track.
const advance = (opts) => (busy ? undefined : start(nextTrack(), opts));

function previous() {
  const d = deck();
  if (!current || busy) return;
  if (d.currentTime > 3 || !history.length) { d.currentTime = 0; renderProgress(); syncMediaPosition(true); return; }
  const prev = history.pop();
  const was = current;
  queue.unshift(was);
  if (!playing) setPlaying(true);
  start(prev, { crossfade: true, record: false, requeue: false }).then((shown) => {
    // Paused (or blocked) before it played: put the queue and history back as they were.
    if (shown || playing) return;
    if (queue[0] === was) queue.shift();
    history.push(prev);
  });
}

function onTrackError() {
  clearTimeout(errorRetryTimer);
  errorStreak += 1;
  const delay = errorStreak > 5 ? Math.min(30, 2 ** (errorStreak - 5)) * 1000 : 800;
  if (errorStreak > 5) setStatus("Can't reach the music. Retrying…");
  errorRetryTimer = setTimeout(() => { errorRetryTimer = null; if (playing) advance(); }, delay);
}

let repeatOne = store.get("repeatOne", false);

function renderRepeatUI() {
  ui.repeatBadge.hidden = !repeatOne;
  ui.linerRepeat.setAttribute("aria-pressed", String(repeatOne));
}

function toggleRepeat() {
  repeatOne = !repeatOne;
  store.set("repeatOne", repeatOne);
  renderRepeatUI();
  toast(repeatOne ? "Repeat one on" : "Repeat one off");
}

ui.repeatBadge.addEventListener("click", toggleRepeat);
ui.linerRepeat.addEventListener("click", toggleRepeat);

decks.forEach((d) => {
  d.addEventListener("timeupdate", () => {
    if (d !== deck()) return;
    renderProgress();
    if (sleepRunning) {
      const leftMs = sleepEndsAt - Date.now();
      // Tick only when the whole-second readout changes (or time is up), not on every timeupdate.
      const inFade = leftMs <= Math.min(SLEEP_FADE_S, sleepTotalS * 0.25) * 1000;
      if (leftMs <= 0 || (inFade && Math.ceil(leftMs / 1000) !== sleepLeftS)) tickTimers();
    }
    if (!repeatOne && decks.length === 2 && playing && d.duration > CROSSFADE_S * 3 && d.duration - d.currentTime <= CROSSFADE_S) {
      advance({ crossfade: true, auto: true });
    }
  });
  d.addEventListener("durationchange", () => { if (d === deck()) { renderProgress(); syncMediaPosition(true); } });
  d.addEventListener("ended", () => {
    if (d !== deck() || !playing) return;
    if (repeatOne) {
      d.currentTime = 0;
      d.play().catch(() => {});
      renderProgress();
      syncMediaPosition(true);
    } else {
      advance({ auto: true });
    }
  });
  // Ignore deck error events while busy: start()'s catch block already handles them.
  d.addEventListener("error", () => { if (!busy && d === deck() && playing && d.getAttribute("src")) onTrackError(); });
});

async function play() {
  if (!albums.length) return;
  const wasPaused = !playing;
  setPlaying(true);
  ensureAnalyser();
  if (!current) return advance();
  const d = deck();
  // Restored track on boot has metadata displayed but no audio buffered yet.
  if (!d.getAttribute("src")) return start(current, { record: false });
  if (wasPaused) playNeedleDrop();
  decks.forEach((x) => { if (x !== d) stopDeck(x); });
  cancelFade(d);
  d.level = 1;
  applyVolume(d);
  try { await d.play(); } catch { advance(); }
}

function pause() {
  clearTimeout(errorRetryTimer);
  errorRetryTimer = null;
  pendingAdvance = null;
  hideStandbyTrack();
  setPlaying(false);
  hideActivity();
  decks.forEach((d) => (d === deck() ? (cancelFade(d), d.pause()) : stopDeck(d)));
}

const togglePlay = () => (playing ? pause() : play());

function setPlaying(on) {
  playing = on;
  if (!on) ambientAudition = false;
  document.body.classList.toggle("paused", !on);
  ui.play.classList.toggle("playing", on);
  ui.play.setAttribute("aria-label", on ? "Pause" : "Play");
  updateTonearm();
  if (on) startHaloLoop();
  else stopHaloLoop();
  syncAmbientAll();
  if (!on) scheduleAudioSuspend();
  if ("mediaSession" in navigator) {
    navigator.mediaSession.playbackState = on ? "playing" : "paused";
    syncMediaPosition(true);
  }
  wake();
}

let lastPosSync = 0;
/** Keep OS lock-screen / Control Center progress bar synced with the active audio deck. */
function syncMediaPosition(force = false) {
  if (!("mediaSession" in navigator) || typeof navigator.mediaSession.setPositionState !== "function") return;
  const now = performance.now();
  if (!force && now - lastPosSync < 4000) return;
  const d = deck();
  if (!d || !Number.isFinite(d.duration) || d.duration <= 0) return;
  lastPosSync = now;
  try {
    navigator.mediaSession.setPositionState({
      duration: d.duration,
      playbackRate: d.playbackRate > 0 ? d.playbackRate : 1,
      position: Math.max(0, Math.min(d.duration, d.currentTime || 0)),
    });
  } catch { /* older Safari / invalid transient state */ }
}

// --------------------------------------------------- progress & halo ---

let dragging = false;
let seekPct = 0; // 0..1
let haloPhase = 0;
let bassSmooth = 0;
let rafId = null;

const fmt = (s) => (Number.isFinite(s)
  ? `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`
  : "00:00");

let isDraggingVinyl = false;

function updateTonearm() {
  const armDeg = playing && !isDraggingVinyl ? (20 + seekPct * 12) : 0;
  ui.tonearmPivot.style.transform = `rotate(${armDeg.toFixed(1)}deg)`;
}

function drawProgress(pct) {
  const clamped = Math.max(0, Math.min(1, pct));
  const val = clamped * 100;
  ui.progTrack.style.setProperty("--p", val.toFixed(2));
  if (val < 0.4) ui.progTrack.dataset.at = "start";
  else if (val > 99.6) ui.progTrack.dataset.at = "end";
  else delete ui.progTrack.dataset.at;
}

function renderProgress() {
  if (dragging) return;
  const d = deck();
  seekPct = d.duration ? Math.max(0, Math.min(1, d.currentTime / d.duration)) : 0;
  ui.seek.value = String(Math.round(seekPct * 1000));
  ui.elapsed.textContent = fmt(d.currentTime);
  ui.duration.textContent = fmt(d.duration);
  drawProgress(seekPct);
  updateTonearm();
  if (playing) syncMediaPosition(false);
}

ui.seek.addEventListener("input", () => {
  dragging = true;
  ui.progTrack.classList.add("dragging");
  seekPct = Number(ui.seek.value) / 1000;
  ui.elapsed.textContent = fmt(seekPct * (deck().duration || 0));
  drawProgress(seekPct);
  updateTonearm();
});
ui.seek.addEventListener("change", () => {
  const d = deck();
  if (d.duration) d.currentTime = (Number(ui.seek.value) / 1000) * d.duration;
  dragging = false;
  ui.progTrack.classList.remove("dragging");
  renderProgress();
  syncMediaPosition(true);
});

function stopHaloLoop() {
  if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
  bassSmooth = 0;
  ui.vinylGlow.style.transform = "";
  ui.vinylGlow.style.opacity = "";
}

function haloLoop() {
  rafId = null;
  if (!playing || document.hidden || reducedMotion) { stopHaloLoop(); return; }
  haloPhase += 0.085;
  const rawBass = sampleBass();
  bassSmooth += (rawBass - bassSmooth) * 0.18;
  ui.vinylGlow.style.transform = `scale(${(0.90 + bassSmooth * 0.38).toFixed(3)})`;
  ui.vinylGlow.style.opacity = (0.24 + bassSmooth * 0.44).toFixed(3);
  rafId = requestAnimationFrame(haloLoop);
}

function startHaloLoop() {
  if (!playing || reducedMotion || document.hidden) { stopHaloLoop(); return; }
  if (rafId === null) rafId = requestAnimationFrame(haloLoop);
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopHaloLoop();
  else if (playing) startHaloLoop();
});

// --------------------------------------------------------------- now playing ---

function setStatus(text) { ui.status.textContent = text; }

function showTrack(track, { auto = false, restore = false } = {}) {
  const showAlbum = station === ALL || station === NYC || station === FAVS;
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

  if (!restore) {
    // Expressive spring drop-in for vinyl + text
    ui.now.classList.remove("swap");
    ui.vinylSpring.classList.remove("drop-in");
    void ui.now.offsetWidth; // restart the animation
    ui.now.classList.add("swap");
    ui.vinylSpring.classList.add("drop-in");
  }

  ui.seek.disabled = restore;
  seekPct = 0;
  ui.seek.value = "0";
  ui.elapsed.textContent = "00:00";
  ui.duration.textContent = "00:00";
  drawProgress(0);
  updateTonearm();
  if (playing) {
    if (!auto) playNeedleDrop();
    startHaloLoop();
    if (document.body.classList.contains("hud-soft")) revealStandbyTrack(track);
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
  ui.favBtn.hidden = !current;
  ui.favBtn.setAttribute("aria-pressed", String(isFav));
  ui.favBtn.setAttribute("aria-label", isFav ? "Remove from Favorites" : "Favorite track");
  ui.linerFav.setAttribute("aria-pressed", String(isFav));
  ui.linerFavLabel.textContent = isFav ? "Favorited" : "Favorite";
  ui.linerFav.disabled = !current;
}

ui.favBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleFavorite();
});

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
  ui.linerReshuffle.hidden = linerTab !== "upnext" || tracksFor(station).length < 2;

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
    li.className = "liner-row";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "liner-play-btn";
    const info = document.createElement("span");
    info.className = "liner-track-info";
    const tt = document.createElement("span");
    tt.className = "liner-track-title";
    tt.textContent = track.title;
    const sub = document.createElement("span");
    sub.className = "liner-track-sub";
    sub.textContent = track.artist ? `${track.artist} · ${track.album}` : track.album;
    info.append(tt, sub);
    b.append(trackLead(track.album), info);
    b.addEventListener("click", () => {
      if (busy) return; // a track is still loading; start() would ignore this one
      if (queueIdx >= 0) queue.splice(queueIdx, 1);
      ui.liner.close();
      if (!playing) setPlaying(true);
      start(track, { crossfade: true });
    });
    const fav = document.createElement("button");
    fav.type = "button";
    fav.className = "liner-row-fav";
    const isFav = favorites.has(track.src);
    fav.setAttribute("aria-pressed", String(isFav));
    fav.setAttribute("aria-label", isFav ? `Remove ${track.title} from Favorites` : `Favorite ${track.title}`);
    fav.innerHTML = BURST_SVGS[0];
    fav.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleFavorite(track);
    });
    li.append(b, fav);
    return li;
  }));
}

function openLiner() {
  if (!albums.length || isModalOpen()) return;
  renderLiner();
  ui.liner.showModal();
  wake();
}

ui.linerFav.addEventListener("click", () => toggleFavorite());
ui.linerReshuffle.addEventListener("click", () => {
  if (tracksFor(station).length < 2) return;
  queue = [];
  ensureQueue(4);
  renderLiner();
  toast("Reshuffled Up Next");
});
ui.linerAlbum.addEventListener("click", () => {
  if (!current) return;
  const album = current.album;
  ui.liner.close();
  pickStation(album, { keepCurrent: true });
});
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
  // Primary button only, respect zen wake-on-first-tap, and ignore gestures while library is still loading.
  if (!e.isPrimary || e.button !== 0 || document.body.classList.contains("hud-soft") || ui.play.disabled || performance.now() <= swallowClickUntil) return;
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
      else if (!busy) { if (!playing) setPlaying(true); advance({ crossfade: true }); }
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
  const onError = () => {
    if (ui.cover.getAttribute("src") !== src) return;
    ui.cover.hidden = true;
    document.body.classList.remove("has-cover");
    document.documentElement.style.setProperty("--cover", "none");
  };
  if (ui.cover.getAttribute("src") !== src) {
    ui.cover.onload = onLoad;
    ui.cover.onerror = onError;
    ui.cover.src = src;
  } else if (ui.cover.complete) {
    if (ui.cover.naturalWidth) onLoad();
    else onError();
  }
}

// ---------------------------------------------------------- nyc weather & mood ---

const NYC_LAT = 40.7128;
const NYC_LON = -74.0060;
const WEATHER_REFRESH_MS = 15 * 60_000;
let nycWeather = null; // { tempC, code, kind, icon, label, isDay, fetchedAt }

function classifyWmo(code, isDay) {
  if (code >= 95) return { kind: "storm", icon: "⛈", label: "Storm" };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { kind: "snow", icon: "❄", label: "Snow" };
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return { kind: "rain", icon: "🌧", label: "Rain" };
  if (code === 2 || code === 3 || code === 45 || code === 48) return { kind: "cloudy", icon: "☁", label: "Cloudy" };
  return { kind: "clear", icon: isDay ? "☀" : "☾", label: isDay ? "Clear" : "Clear Night" };
}

function nycLocalHour(date = new Date()) {
  try {
    const h = Number(new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", hour: "numeric", hour12: false,
    }).format(date));
    return Number.isFinite(h) ? h % 24 : date.getHours();
  } catch { return date.getHours(); }
}

function nycDaypart(date = new Date()) {
  const h = nycLocalHour(date);
  if (h >= 5 && h < 12) return { id: "morning", label: "Morning" };
  if (h >= 12 && h < 17) return { id: "afternoon", label: "Afternoon" };
  if (h >= 17 && h < 22) return { id: "evening", label: "Evening" };
  return { id: "night", label: "Late Night" };
}

/** Current Manhattan mood combining live weather (when online) with NYC time of day. */
function nycMood() {
  const part = nycDaypart();
  const kind = nycWeather?.kind || null;
  const tag = kind === "storm" ? "Storm"
    : kind === "snow" ? "Snow"
    : kind === "rain" ? (part.id === "morning" ? "Morning Rain" : "Rain")
    : part.label;
  return { part: part.id, partLabel: part.label, kind, tag, icon: nycWeather?.icon || (isNycDaytime() ? "☀" : "☾") };
}

/** Pick albums matching the current NYC weather & daypart, configurable via config.albums.<name>.moods. */
function nycMoodAlbums() {
  const { part, kind } = nycMood();
  const defaultTags = (name) => {
    const n = name.toLowerCase();
    const tags = [];
    if (/bossa|rio|summer|sims|lego|morning/.test(n)) tags.push("morning", "afternoon", "clear");
    if (/jazz|afternoon|coffee|cafe/.test(n)) tags.push("afternoon", "evening", "rain", "cloudy", "snow");
    if (/paris|romance|evening|sunset/.test(n)) tags.push("evening", "night", "rain", "snow", "cloudy");
    if (/journey|secret|lair|night|dream|midnight|space/.test(n)) tags.push("night", "evening", "rain", "storm", "snow");
    return tags.length ? tags : ["morning", "afternoon", "evening", "night", "clear", "cloudy", "rain", "snow", "storm"];
  };
  const scored = albums.map((a) => {
    const raw = config.albums?.[a.name]?.moods;
    const tags = Array.isArray(raw) && raw.length ? raw : defaultTags(a.name);
    let score = 0;
    if (kind && tags.includes(kind)) score += 2;
    if (tags.includes(part)) score += 1;
    return { a, score };
  });
  const best = scored.filter((x) => x.score >= 2).map((x) => x.a);
  if (best.length) return best;
  const decent = scored.filter((x) => x.score >= 1).map((x) => x.a);
  return decent.length ? decent : albums;
}

/** Pick NYC scenes matching live Manhattan weather & daypart (falls back to all scenes). */
function nycMoodScenes() {
  if (!scenes.length) return [];
  const { part, kind } = nycMood();
  const match = (re) => scenes.filter((s) => re.test(`${s.id} ${s.label}`.toLowerCase()));
  if (kind === "storm") {
    const m = match(/thunder|storm/);
    if (m.length) return m;
    const r = match(/rain/);
    if (r.length) return r;
  }
  if (kind === "snow") {
    const m = match(/snow/);
    if (m.length) return m;
  }
  if (kind === "rain") {
    if (part === "morning") {
      const mr = match(/morning.*rain|rain.*morning/);
      if (mr.length) return mr;
    }
    const r = match(/rain/);
    if (r.length) return r;
  }
  if (kind === "clear" || kind === "cloudy" || !kind) {
    const dry = scenes.filter((s) => !/rain|thunder|storm|snow|heavy/.test(`${s.id} ${s.label}`.toLowerCase()));
    if (part === "morning") {
      const m = dry.filter((s) => /morning|stroll|around/.test(`${s.id} ${s.label}`.toLowerCase()));
      if (m.length) return m;
    }
    const stroll = dry.filter((s) => /stroll|around/.test(`${s.id} ${s.label}`.toLowerCase()));
    if (stroll.length) return stroll;
    if (dry.length) return dry;
  }
  return scenes;
}

/** Formatted HH:MM in America/New_York when the device is in a different time zone; empty if already in NYC time. */
function nycRemoteTime(date = new Date()) {
  try {
    const local = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const nyc = date.toLocaleTimeString([], { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    return nyc !== local ? nyc : "";
  } catch { return ""; }
}

function renderWeather() {
  if (!nycWeather) {
    ui.weatherBadge.hidden = true;
    renderStandbyMeta();
    return;
  }
  const nycTime = nycRemoteTime();
  ui.weatherBadge.textContent = nycTime
    ? `NYC ${nycTime} · ${nycWeather.tempC}°C ${nycWeather.icon}`
    : `NYC · ${nycWeather.tempC}°C ${nycWeather.icon}`;
  ui.weatherBadge.hidden = false;
  if (station === NYC) renderStationPill();
  renderStandbyMeta();
}

/** Optional live Manhattan weather in °C via Open-Meteo (disable with `"weather": false` in config.json); fails silently offline. */
async function fetchNycWeather() {
  if (config.weather === false || document.hidden) return;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${NYC_LAT}&longitude=${NYC_LON}` +
    `&current=temperature_2m,weather_code,is_day&temperature_unit=celsius&timezone=America%2FNew_York`;
  let timer;
  try {
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    if (ctrl) timer = setTimeout(() => ctrl.abort(), 6000);
    const r = await fetch(url, { cache: "no-store", ...(ctrl ? { signal: ctrl.signal } : {}) });
    if (!r.ok) return;
    const data = await r.json();
    const cur = data?.current;
    if (!cur || typeof cur.temperature_2m !== "number") return;
    const isDay = cur.is_day === 1;
    const prevKind = nycWeather?.kind ?? null;
    nycWeather = {
      tempC: Math.round(cur.temperature_2m),
      code: Number(cur.weather_code ?? 0),
      isDay,
      fetchedAt: Date.now(),
      ...classifyWmo(Number(cur.weather_code ?? 0), isDay),
    };
    renderWeather();
    if (station === NYC && nycWeather.kind !== prevKind) {
      queue = [];
      applyScene();
    }
    if (ambientNycLive && ambientEnabled && nycWeather.kind !== prevKind) {
      syncNycAmbient();
    }
  } catch {
    // Offline or Pi-only LAN without internet: keep weather badge hidden cleanly.
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- stations ---

function stationLabel(choice) {
  if (choice === ALL) return "Shuffle everything";
  if (choice === NYC) return `Auto NYC · ${nycMood().tag}`;
  if (choice === FAVS) return "Favorites";
  return choice;
}

function renderStationPill() {
  ui.stationName.textContent = stationLabel(station);
  const dot = ui.station.querySelector(".split-dot");
  dot.classList.toggle("all", station === ALL);
  dot.classList.toggle("nyc", station === NYC);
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
  const nycLead = () => {
    const s = document.createElement("span");
    s.className = "dot nyc";
    s.textContent = nycMood().icon;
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
    listItem({ label: "Auto NYC Mood", meta: nycMood().tag, current: station === NYC, lead: nycLead(), onPick: () => pickStation(NYC) }),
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

function pickStation(choice, { keepCurrent = false } = {}) {
  if (choice === station) return;
  const wasNyc = station === NYC;
  station = choice;
  store.set("station", station);
  queue = [];
  renderStationPill();
  if (wasNyc !== (station === NYC) && sceneChoice === AUTO) applyScene();
  if (keepCurrent && current) {
    // Keep the current track playing and just queue upcoming tracks from the chosen album.
    ui.artist.replaceChildren(document.createTextNode(current.artist || current.album));
  } else if (playing) {
    if (busy) pendingAdvance = { crossfade: true };
    else advance({ crossfade: true });
  } else {
    // Clear any paused/restored track from the previous station so Play starts the new station.
    current = null;
    stopDeck(deck());
    ui.title.textContent = "Lofi";
    ui.artist.textContent = "\u00a0";
    ui.seek.disabled = true;
    drawProgress(0);
    renderFavoriteUI();
    if (station !== ALL && station !== NYC && station !== FAVS) showCover(coverFor(station), colorFor(station));
    else showCover(null, config.defaultColor);
  }
  toast(stationLabel(station));
}

function cycleStation() {
  if (!albums.length) return;
  const choices = [ALL, NYC, ...(favoriteTracks().length ? [FAVS] : []), ...albums.map((a) => a.name)];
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
let lastSceneLabel = "";
let postcardTimer;

function hidePostcard() {
  clearTimeout(postcardTimer);
  ui.postcard.classList.remove("show");
  ui.postcard.setAttribute("aria-hidden", "true");
}

/** Compact M3E "Drifting to…" postcard pill when the background switches to a new NYC scene. */
function showPostcard(label, ms = 3200) {
  if (!label) return;
  clearTimeout(toastTimer);
  ui.toast.classList.remove("show");
  ui.postcardScene.textContent = label;
  ui.postcard.classList.add("show");
  ui.postcard.setAttribute("aria-hidden", "false");
  clearTimeout(postcardTimer);
  postcardTimer = setTimeout(hidePostcard, ms);
}

/** The parts to shuffle: one pinned scene, NYC mood scenes when Auto NYC Mood is active, or all scenes. */
function currentPool() {
  const pinned = sceneChoice !== AUTO && scenes.find((s) => s.id === sceneChoice);
  if (pinned) return { id: pinned.id, parts: pinned.parts.slice() };
  if (station === NYC) {
    const chosen = nycMoodScenes();
    return { id: `nyc:${nycMood().kind || nycMood().part}:${chosen.map((s) => s.id).join(",")}`, parts: chosen.flatMap((s) => s.parts) };
  }
  return { id: AUTO, parts: scenes.flatMap((s) => s.parts) };
}

function currentPoster() {
  const src = screens[shown]?.dataset.src;
  return (src && posterOf.get(src)) || scenes.find((s) => s.poster)?.poster || null;
}

function renderStandbyMeta() {
  const parts = [];
  const nycTime = nycRemoteTime();
  if (nycWeather) {
    parts.push(nycTime
      ? `NYC ${nycTime} · ${nycWeather.tempC}°C ${nycWeather.icon}`
      : `NYC · ${nycWeather.tempC}°C ${nycWeather.icon}`);
  } else if (nycTime) {
    parts.push(`NYC ${nycTime}`);
  }
  if (lastSceneLabel) parts.push(lastSceneLabel);
  ui.standbyMeta.textContent = parts.join("  ·  ");
  ui.standbyMeta.hidden = !parts.length;
}

let standbyTrackTimer;
function hideStandbyTrack() {
  clearTimeout(standbyTrackTimer);
  ui.standbyTrack.classList.remove("show");
  ui.standbyTrack.setAttribute("aria-hidden", "true");
}

/** Briefly reveal the new track title & artist under StandBy when tracks change in zen mode. */
function revealStandbyTrack(track, ms = 3800) {
  if (!track) return;
  ui.standbyTrack.replaceChildren(document.createTextNode(track.title));
  if (track.artist) {
    const s = document.createElement("span");
    s.textContent = ` · ${track.artist}`;
    ui.standbyTrack.append(s);
  }
  ui.standbyTrack.classList.add("show");
  ui.standbyTrack.setAttribute("aria-hidden", "false");
  clearTimeout(standbyTrackTimer);
  standbyTrackTimer = setTimeout(hideStandbyTrack, ms);
}

function setPoster() {
  const poster = currentPoster();
  document.documentElement.style.setProperty("--poster", poster ? `url("${poster}")` : "none");
  const src = screens[shown]?.dataset.src;
  const label = (src && sceneLabelOf.get(src))
    || (sceneChoice !== AUTO ? scenes.find((s) => s.id === sceneChoice)?.label : scenes[0]?.label)
    || "";
  lastSceneLabel = label;
  ui.sceneBadge.textContent = label;
  ui.sceneBadge.hidden = !label;
  renderStandbyMeta();
}

function pickScene(id) {
  sceneChoice = id;
  store.set("scene", id);
  applyScene();
  const label = id === AUTO ? "Shuffle all scenes" : scenes.find((s) => s.id === id)?.label;
  if (label && (id === AUTO || !videoActive())) toast(label);
}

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
const unloadTimers = new Map();
let videoRetryTimer = null;
let videoErrorStreak = 0;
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
  clearTimeout(unloadTimers.get(screen));
  unloadTimers.delete(screen);
  if (screen.dataset.src === src) return;
  screen.dataset.src = src;
  screen.src = src;
}

/** Drop a screen's video so the browser stops buffering it and frees the memory. */
function unload(screen) {
  clearTimeout(unloadTimers.get(screen));
  unloadTimers.delete(screen);
  if (!screen.dataset.src) return;
  delete screen.dataset.src;
  screen.pause();
  screen.removeAttribute("src");
  screen.load();
}

async function swapTo(src) {
  if (!src) return;
  if (!videoActive()) { needsSwap = true; return; }
  if (swapping) { pendingSrc = src; return; }
  clearTimeout(videoRetryTimer);
  videoRetryTimer = null;
  swapping = true;
  const prevSrc = screens[shown]?.dataset.src || "";
  const prevLabel = prevSrc ? (sceneLabelOf.get(prevSrc) || "") : "";
  const incoming = screens[1 - shown];
  const outgoing = screens[shown];
  load(incoming, src);
  incoming.currentTime = 0;
  incoming.loop = loopOnly();
  try { await incoming.play(); } catch { /* shows the poster backdrop instead */ }
  if (!videoActive()) {
    // Video went off or hidden mid-swap: free the part and drop any queued swap; applyVideo() redoes it.
    unload(incoming);
    pendingSrc = null;
    needsSwap = true;
    swapping = false;
    return;
  }
  incoming.classList.add("on");
  outgoing.classList.remove("on");
  shown = 1 - shown;
  swapping = false;
  setPoster();
  // Celebrate crossfading into a different NYC neighborhood/weather scene (not initial boot or same-scene parts).
  if (prevLabel && lastSceneLabel && lastSceneLabel !== prevLabel && videoActive()) {
    showPostcard(lastSceneLabel);
  }
  // Once the crossfade is done, empty the old screen. The next part loads near the end.
  clearTimeout(unloadTimers.get(outgoing));
  unloadTimers.set(outgoing, setTimeout(() => {
    unloadTimers.delete(outgoing);
    if (!swapping && outgoing !== screens[shown]) unload(outgoing);
  }, PART_FADE_S * 1000 + 200));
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
  v.addEventListener("playing", () => { videoErrorStreak = 0; });
  v.addEventListener("error", () => {
    if (v !== screens[shown] || !v.dataset.src || !videoActive()) return;
    clearTimeout(videoRetryTimer);
    videoErrorStreak += 1;
    const delay = Math.min(30_000, 2000 * 2 ** Math.min(4, videoErrorStreak - 1));
    videoRetryTimer = setTimeout(() => {
      videoRetryTimer = null;
      if (videoActive() && !loopOnly()) swapTo(nextPart());
    }, delay);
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
  if (!videoActive()) { clearTimeout(videoRetryTimer); videoRetryTimer = null; screens.forEach((v) => v.pause()); return; }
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

/** Immediately drift to another NYC scene (or another part if pinned to one scene). */
function driftScene() {
  if (!scenes.length) return;
  if (!videoOn) { toast("Video is off"); return; }
  if (!pool?.parts.length) return;
  const curSrc = screens[shown]?.dataset.src || "";
  const otherScenes = pool.parts.filter((p) => sceneLabelOf.get(p) !== lastSceneLabel);
  if (otherScenes.length) {
    const pick = otherScenes[Math.floor(Math.random() * otherScenes.length)];
    const idx = partQueue.indexOf(pick);
    if (idx >= 0) partQueue.splice(idx, 1);
    swapTo(pick);
    return;
  }
  const otherParts = pool.parts.filter((p) => p !== curSrc);
  if (otherParts.length) {
    const pick = otherParts[Math.floor(Math.random() * otherParts.length)];
    swapTo(pick);
    toast(`Next part · ${lastSceneLabel || "Scene"}`);
  } else {
    toast("Only one part in this scene");
  }
}

ui.videoToggle.addEventListener("click", toggleVideo);
ui.sceneBadge.addEventListener("click", driftScene);
// Don't spend battery or data on a video nobody can see.
document.addEventListener("visibilitychange", () => {
  applyVideo();
  syncWakeLock();
  if (!document.hidden) {
    tickClock();
    if (focusRunning || sleepRunning) tickTimers();
    if (!nycWeather || Date.now() - nycWeather.fetchedAt >= WEATHER_REFRESH_MS) fetchNycWeather();
  }
});

// ------------------------------------------------------------ soften hud ---

let softenTimer;

function enterSoften() {
  if (!playing || isModalOpen()) return;
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  document.body.classList.add("hud-soft");
}

function wake() {
  clearTimeout(softenTimer);
  hideStandbyTrack();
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
let lastPointerWake = 0;
["pointermove", "pointerdown", "touchstart", "wheel"].forEach((type) => {
  document.addEventListener(type, (e) => {
    if (type === "pointermove") {
      // ignore synthetic zero-distance moves some browsers fire after layout changes
      const key = `${e.screenX},${e.screenY}`;
      if (key === lastPointer) return;
      lastPointer = key;
      // Throttle timer churn while already awake during normal mouse movement.
      const now = performance.now();
      if (!document.body.classList.contains("hud-soft") && now - lastPointerWake < 500) return;
      lastPointerWake = now;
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

let lastNycDaypart = nycDaypart().id;
let lastTimeStr = "";
let lastDateStr = "";
function tickClock() {
  if (document.hidden) return;
  const now = new Date();
  const timeStr = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  if (timeStr !== lastTimeStr) {
    lastTimeStr = timeStr;
    ui.clock.textContent = timeStr;
    ui.standbyTime.textContent = timeStr;
    // Refresh NYC remote clock in weather/StandBy badges on minute rollover when outside NYC.
    if (nycRemoteTime(now)) renderWeather();
  }
  const dateStr = now.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  if (dateStr !== lastDateStr) {
    lastDateStr = dateStr;
    ui.standbyDate.textContent = dateStr;
  }
  const light = isNycDaytime(now);
  if (light !== lastLightMode) applyTonalScheme(currentSeed);
  const part = nycDaypart(now).id;
  if (part !== lastNycDaypart) {
    lastNycDaypart = part;
    if (station === NYC) {
      queue = [];
      applyScene();
      if (ui.liner.open) renderLiner();
      renderStationPill();
    }
    if (ambientNycLive && ambientEnabled) syncNycAmbient();
  }
}
tickClock();
setInterval(tickClock, 10_000);
setInterval(fetchNycWeather, WEATHER_REFRESH_MS);

// ------------------------------------------------------------ ambient mixer ---

const AMBIENT_LAYERS = [
  { id: "rain",  label: "Rain",          gain: 0.55, icon: '<path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>' },
  { id: "vinyl", label: "Vinyl Crackle", gain: 0.45, icon: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="2.2"/>' },
  { id: "city",  label: "NYC Hum",       gain: 0.50, icon: '<path d="M4 21V9l5-3v15H4zm7 0V3l5 3v15h-5zm7 0v-9l2-1v10h-2z"/>' },
  { id: "cafe",  label: "Café",          gain: 0.55, icon: '<path d="M18 8h1a4 4 0 0 1 0 8h-1v1a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V8h14zm0 6h1a2 2 0 0 0 0-4h-1v4zM6 2h2v3H6V2zm5 0h2v3h-2V2z"/>' },
];

const AMBIENT_PRESETS = {
  rainy: { label: "Rainy Night", levels: { rain: 65, vinyl: 25, city: 20, cafe: 0 } },
  cafe:  { label: "Coffee Shop", levels: { rain: 20, vinyl: 15, city: 0, cafe: 60 } },
  city:  { label: "NYC Late",    levels: { rain: 0, vinyl: 20, city: 55, cafe: 15 } },
};

/** Dynamic ambient blend matching Manhattan's live weather and daypart. */
function nycAmbientLevels() {
  const { kind, part } = nycMood();
  if (kind === "storm") return { rain: 80, vinyl: 20, city: 25, cafe: 0 };
  if (kind === "rain") {
    return part === "morning"
      ? { rain: 55, vinyl: 15, city: 15, cafe: 25 }
      : { rain: 65, vinyl: 20, city: 20, cafe: 0 };
  }
  if (kind === "snow") return { rain: 0, vinyl: 35, city: 25, cafe: 30 };
  if (kind === "cloudy") {
    return (part === "morning" || part === "afternoon")
      ? { rain: 0, vinyl: 20, city: 15, cafe: 50 }
      : { rain: 0, vinyl: 25, city: 40, cafe: 20 };
  }
  if (part === "morning") return { rain: 0, vinyl: 15, city: 20, cafe: 45 };
  if (part === "afternoon") return { rain: 0, vinyl: 20, city: 25, cafe: 40 };
  if (part === "evening") return { rain: 0, vinyl: 25, city: 45, cafe: 20 };
  return { rain: 0, vinyl: 30, city: 55, cafe: 0 };
}

const savedAmbient = store.get("ambient", {});
const ambientLevels = Object.fromEntries(
  AMBIENT_LAYERS.map((l) => [l.id, Math.max(0, Math.min(100, Number(savedAmbient?.[l.id]) || 0))]),
);
let ambientEnabled = store.get("ambientOn", true);
let ambientNycLive = store.get("ambientNycLive", false);
const ambientFiles = new Map();     // id -> "/ambient/<file>"
const ambientBuffers = new Map();   // id -> AudioBuffer (real loop or synth fallback)
const ambientLoading = new Map();   // id -> Promise<AudioBuffer | null>
const ambientNodes = new Map();     // id -> { src, gain, stopTimer }
let ambientMaster = null;
let ambientAudition = false;        // lets user preview sliders while paused; resets on pause()

async function loadAmbientFiles() {
  try {
    const items = await listDir("/ambient/");
    items.filter((f) => !f.is_dir && AUDIO_EXT.test(f.name)).forEach((f) => {
      const slug = f.name.replace(AUDIO_EXT, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      if (!ambientFiles.has(slug)) ambientFiles.set(slug, versionedPath(f));
    });
  } catch { /* /ambient/ not served yet; falls back to synth loops */ }
  const count = AMBIENT_LAYERS.filter((l) => ambientFiles.has(l.id)).length;
  ui.ambientSource.textContent = count
    ? `Seamless Pi loops (${count}/${AMBIENT_LAYERS.length} layers)`
    : "Synthesized ambient layers (offline-ready)";
}

/** Synthesize a clean, seamless 4-second AudioBuffer fallback if a layer has no file on the Pi. */
function buildSynthAmbientBuffer(ctx, id) {
  const sr = ctx.sampleRate;
  const len = sr * 4;
  const buf = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const out = buf.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, brown = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (id === "city") {
        brown = (brown + 0.025 * w) / 1.025;
        out[i] = brown * 1.8;
      } else if (id === "vinyl") {
        b0 = 0.99 * b0 + w * 0.015;
        const pop = Math.random() < 0.00055 ? (Math.random() * 2 - 1) * 0.42 : 0;
        out[i] = b0 * 0.32 + pop;
      } else if (id === "cafe") {
        b0 = 0.996 * b0 + w * 0.04;
        b1 = 0.95 * b1 + w * 0.06;
        const swell = 0.72 + 0.28 * Math.sin((i / len) * Math.PI * 4 + ch * 1.7);
        out[i] = (b0 * 0.55 + b1 * 0.35) * swell;
      } else {
        // Rain: soft pink-ish hiss with gentle shimmer
        b0 = 0.997 * b0 + w * 0.029;
        b1 = 0.985 * b1 + w * 0.032;
        b2 = 0.950 * b2 + w * 0.048;
        out[i] = (b0 + b1 + b2 + w * 0.06) * 0.45;
      }
    }
    // Crossfade the final 0.2s into the first 0.2s so the 4s synth buffer loops seamlessly.
    const xf = Math.floor(sr * 0.2);
    for (let i = 0; i < xf; i++) {
      const t = i / xf;
      out[i] = out[i] * t + out[len - xf + i] * (1 - t);
    }
  }
  return buf;
}

async function getAmbientBuffer(ctx, id) {
  if (ambientBuffers.has(id)) return ambientBuffers.get(id);
  if (ambientLoading.has(id)) return ambientLoading.get(id);
  const p = (async () => {
    const url = ambientFiles.get(id);
    if (url) {
      try {
        const res = await fetch(url);
        if (res.ok) {
          const arr = await res.arrayBuffer();
          const decoded = await ctx.decodeAudioData(arr);
          ambientBuffers.set(id, decoded);
          return decoded;
        }
      } catch { /* fall back to synth */ }
    }
    const synth = buildSynthAmbientBuffer(ctx, id);
    ambientBuffers.set(id, synth);
    return synth;
  })().finally(() => ambientLoading.delete(id));
  ambientLoading.set(id, p);
  return p;
}

function ensureAmbientMaster(ctx) {
  if (ambientMaster) return ambientMaster;
  ambientMaster = ctx.createGain();
  ambientMaster.gain.value = muted ? 0 : sleepScale;
  ambientMaster.connect(ctx.destination);
  return ambientMaster;
}

function stopAmbientLayer(id, immediate = false) {
  const node = ambientNodes.get(id);
  if (!node) return;
  ambientNodes.delete(id);
  clearTimeout(node.stopTimer);
  if (!immediate && sleepScale > 0.001) {
    try {
      const ctx = audioCtx;
      if (ctx) {
        const now = ctx.currentTime;
        node.gain.gain.cancelScheduledValues(now);
        node.gain.gain.setValueAtTime(node.gain.gain.value, now);
        node.gain.gain.linearRampToValueAtTime(0, now + 0.18);
        node.stopTimer = setTimeout(() => {
          try { node.src.stop(); node.src.disconnect(); node.gain.disconnect(); } catch {}
        }, 210);
        return;
      }
    } catch {}
  }
  try { node.src.stop(); node.src.disconnect(); node.gain.disconnect(); } catch {}
}

async function syncAmbientLayer(id) {
  const layer = AMBIENT_LAYERS.find((l) => l.id === id);
  if (!layer) return;
  const pct = ambientLevels[id] || 0;
  const shouldPlay = ambientEnabled && pct > 0 && !muted && (playing || ambientAudition);
  if (!shouldPlay) {
    stopAmbientLayer(id);
    return;
  }
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  const master = ensureAmbientMaster(ctx);
  const targetGain = (pct / 100) * layer.gain;
  const existing = ambientNodes.get(id);
  if (existing) {
    const now = ctx.currentTime;
    existing.gain.gain.cancelScheduledValues(now);
    existing.gain.gain.setValueAtTime(existing.gain.gain.value, now);
    existing.gain.gain.linearRampToValueAtTime(targetGain, now + 0.12);
    return;
  }
  const buf = await getAmbientBuffer(ctx, id);
  // Re-check after async decode in case the user paused, muted, disabled ambient, or zeroed the slider.
  const latestPct = ambientLevels[id] || 0;
  if (!buf || !ambientEnabled || latestPct <= 0 || muted || !(playing || ambientAudition) || ambientNodes.has(id)) return;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const gain = ctx.createGain();
  const now = ctx.currentTime;
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime((latestPct / 100) * layer.gain, now + 0.25);
  src.connect(gain);
  gain.connect(master);
  src.start(0);
  ambientNodes.set(id, { src, gain, stopTimer: null });
}

function syncAmbientMaster() {
  if (!ambientMaster || !audioCtx) return;
  const now = audioCtx.currentTime;
  const target = muted ? 0 : sleepScale;
  ambientMaster.gain.cancelScheduledValues(now);
  ambientMaster.gain.setValueAtTime(ambientMaster.gain.value, now);
  ambientMaster.gain.linearRampToValueAtTime(target, now + 0.15);
}

function syncAmbientAll() {
  syncAmbientMaster();
  AMBIENT_LAYERS.forEach((l) => syncAmbientLayer(l.id));
}

function renderAmbientUI() {
  const activeCount = AMBIENT_LAYERS.filter((l) => (ambientLevels[l.id] || 0) > 0).length;
  const live = ambientEnabled && activeCount > 0;
  ui.ambientBtn.classList.toggle("active", live);
  ui.ambientCount.textContent = String(activeCount);
  ui.ambientCount.hidden = !live;
  ui.ambientClear.disabled = activeCount === 0;
  ui.ambientPower.setAttribute("aria-checked", String(ambientEnabled));
  ui.ambientSliders.classList.toggle("muted", !ambientEnabled && activeCount > 0);

  AMBIENT_LAYERS.forEach((l) => {
    const v = ambientLevels[l.id] || 0;
    const row = ui.ambientSliders.querySelector(`[data-amb="${l.id}"]`);
    if (!row) return;
    const wrap = row.querySelector(".amb-slider-wrap");
    const input = row.querySelector("input");
    const pct = row.querySelector(".amb-pct");
    wrap.style.setProperty("--v", String(v));
    if (v <= 0) wrap.dataset.at = "start";
    else if (v >= 100) wrap.dataset.at = "end";
    else delete wrap.dataset.at;
    if (Number(input.value) !== v) input.value = String(v);
    pct.textContent = `${v}%`;
  });

  ui.ambientDialog.querySelectorAll("[data-preset]").forEach((btn) => {
    if (btn.dataset.preset === "nyc") {
      btn.classList.toggle("active", Boolean(ambientEnabled && ambientNycLive));
      return;
    }
    const preset = AMBIENT_PRESETS[btn.dataset.preset];
    const match = ambientEnabled && !ambientNycLive && preset && AMBIENT_LAYERS.every((l) => (ambientLevels[l.id] || 0) === (preset.levels[l.id] || 0));
    btn.classList.toggle("active", Boolean(match));
  });
}

function syncNycAmbient() {
  const levels = nycAmbientLevels();
  AMBIENT_LAYERS.forEach((l) => { ambientLevels[l.id] = levels[l.id] || 0; });
  store.set("ambient", ambientLevels);
  renderAmbientUI();
  syncAmbientAll();
}

function toggleAmbientPower() {
  const hasLevels = AMBIENT_LAYERS.some((l) => (ambientLevels[l.id] || 0) > 0);
  if (!hasLevels && !ambientEnabled) {
    ambientEnabled = true;
    store.set("ambientOn", true);
    renderAmbientUI();
    return;
  }
  if (!hasLevels) {
    toast("Turn up an ambient layer first");
    return;
  }
  ambientEnabled = !ambientEnabled;
  store.set("ambientOn", ambientEnabled);
  if (ambientEnabled && !playing && ui.ambientDialog.open) ambientAudition = true;
  if (!ambientEnabled) ambientAudition = false;
  renderAmbientUI();
  syncAmbientAll();
  if (!ambientEnabled && !playing) scheduleAudioSuspend();
  toast(ambientEnabled ? "Ambient on" : "Ambient off");
}

function setAmbientLevel(id, val, { audition = true } = {}) {
  ambientNycLive = false;
  store.set("ambientNycLive", false);
  ambientLevels[id] = Math.max(0, Math.min(100, Math.round(Number(val) || 0)));
  store.set("ambient", ambientLevels);
  if (ambientLevels[id] > 0 && !ambientEnabled) {
    ambientEnabled = true;
    store.set("ambientOn", true);
  }
  if (audition && ambientLevels[id] > 0 && !playing) ambientAudition = true;
  if (AMBIENT_LAYERS.every((l) => ambientLevels[l.id] === 0)) ambientAudition = false;
  renderAmbientUI();
  syncAmbientAll();
}

function applyAmbientPreset(key) {
  if (key === "nyc") {
    ambientNycLive = true;
    store.set("ambientNycLive", true);
    ambientEnabled = true;
    store.set("ambientOn", true);
    if (!playing) ambientAudition = true;
    syncNycAmbient();
    toast(`NYC Live · ${nycMood().tag}`);
    return;
  }
  const preset = AMBIENT_PRESETS[key];
  if (!preset) return;
  ambientNycLive = false;
  store.set("ambientNycLive", false);
  ambientEnabled = true;
  store.set("ambientOn", true);
  if (!playing) ambientAudition = true;
  AMBIENT_LAYERS.forEach((l) => { ambientLevels[l.id] = preset.levels[l.id] || 0; });
  store.set("ambient", ambientLevels);
  renderAmbientUI();
  syncAmbientAll();
  toast(preset.label);
}

function clearAmbient() {
  ambientNycLive = false;
  store.set("ambientNycLive", false);
  ambientAudition = false;
  AMBIENT_LAYERS.forEach((l) => { ambientLevels[l.id] = 0; });
  store.set("ambient", ambientLevels);
  renderAmbientUI();
  syncAmbientAll();
}

function buildAmbientSliders() {
  ui.ambientSliders.replaceChildren(...AMBIENT_LAYERS.map((l) => {
    const row = document.createElement("div");
    row.className = "amb-row";
    row.dataset.amb = l.id;
    row.innerHTML = `
      <div class="amb-row-head">
        <span class="amb-name"><svg class="amb-ico" viewBox="0 0 24 24" aria-hidden="true">${l.icon}</svg>${l.label}</span>
        <span class="amb-pct">0%</span>
      </div>
      <div class="amb-slider-wrap" data-at="start" style="--v: 0">
        <div class="amb-fill" aria-hidden="true"></div>
        <div class="amb-knob" aria-hidden="true"></div>
        <div class="amb-rest" aria-hidden="true"></div>
        <input class="amb-range" type="range" min="0" max="100" step="1" value="0" aria-label="${l.label} level">
      </div>`;
    const input = row.querySelector("input");
    input.addEventListener("input", () => setAmbientLevel(l.id, input.value));
    return row;
  }));
  renderAmbientUI();
}

function openAmbient() {
  if (ui.ambientDialog.open) { ui.ambientDialog.close(); return; }
  ui.ambientDialog.showModal();
  ui.ambientBtn.setAttribute("aria-expanded", "true");
  wake();
}
ui.ambientBtn.addEventListener("click", openAmbient);
ui.ambientPower.addEventListener("click", toggleAmbientPower);
ui.ambientClear.addEventListener("click", clearAmbient);
ui.ambientDialog.querySelectorAll("[data-preset]").forEach((btn) => {
  btn.addEventListener("click", () => applyAmbientPreset(btn.dataset.preset));
});
ui.ambientDialog.addEventListener("close", () => {
  ui.ambientBtn.setAttribute("aria-expanded", "false");
  // Previewing sliders while paused stops cleanly as soon as the mixer closes, and the
  // AudioContext is suspended even if Clear or a zeroed slider already ended the preview.
  if (!playing) {
    if (ambientAudition) {
      ambientAudition = false;
      syncAmbientAll();
    }
    scheduleAudioSuspend();
  }
  // Free decoded PCM buffers for inactive (0%) layers to keep iOS/iPadOS tab memory lean.
  AMBIENT_LAYERS.forEach((l) => {
    if ((ambientLevels[l.id] || 0) === 0 && !ambientNodes.has(l.id)) ambientBuffers.delete(l.id);
  });
  wake();
});
ui.ambientDialog.addEventListener("click", (e) => { if (e.target === ui.ambientDialog) ui.ambientDialog.close(); });

// ------------------------------------------------------- focus & sleep timer ---

const SLEEP_FADE_S = 120;
const SLEEP_DESC = isIOS
  ? "Dims scene & fades ambient in final 2m, then pauses"
  : "Fades audio & dims scene in final 2m";
let timerTab = "focus";
let focusWorkMinutes = 25;
let focusMinutes = 25;
let focusIsBreak = false;
let focusCompleted = 0; // completed focus intervals in the 4-session Pomodoro cycle
let pauseOnBreak = store.get("pauseOnBreak", false);
let focusTotalS = focusMinutes * 60;
let focusLeftS = focusTotalS;
let focusRunning = false;
let focusEndsAt = 0; // wall-clock deadline so hidden-tab timer throttling never slows countdowns

let sleepMinutes = 30;
let sleepTotalS = sleepMinutes * 60;
let sleepLeftS = sleepTotalS;
let sleepRunning = false;
let sleepEndsAt = 0;

let timerInterval = null;
let wakeLock = null;
let lastRingPct = "";

async function syncWakeLock() {
  if (!("wakeLock" in navigator)) return;
  if (focusRunning && !document.hidden) {
    if (!wakeLock) {
      try {
        wakeLock = await navigator.wakeLock.request("screen");
        wakeLock.addEventListener("release", () => { wakeLock = null; });
      } catch { wakeLock = null; }
    }
  } else if (wakeLock) {
    try { await wakeLock.release(); } catch {}
    wakeLock = null;
  }
}

/** Warm two-tone harmonic chime on Focus completion (respects mute, never touches <audio>). */
function playFocusChime() {
  if (muted) return;
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    [528, 792].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + i * 0.14);
      gain.gain.setValueAtTime(0.0001, now + i * 0.14);
      gain.gain.linearRampToValueAtTime(0.14 / (i + 1), now + i * 0.14 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.14 + 1.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.14);
      osc.stop(now + i * 0.14 + 1.4);
    });
    if (!playing) scheduleAudioSuspend(1650);
  } catch {}
}

function setSleepVisuals(dim, scale) {
  sleepScale = scale;
  document.documentElement.style.setProperty("--sleep-dim", dim.toFixed(3));
  decks.forEach(applyVolume);
  syncAmbientMaster();
}

function renderTimerUI() {
  const focusPausedMid = !focusRunning && focusLeftS < focusTotalS;
  const breakName = focusMinutes >= 15 ? "Long break" : "Short break";
  ui.focusClock.textContent = fmt(focusLeftS);
  ui.focusPhase.textContent = focusRunning
    ? (focusIsBreak ? `${breakName} in progress` : "Focus session active")
    : (focusIsBreak ? breakName : "Focus session");
  ui.focusToggle.textContent = focusRunning ? "Pause" : (focusPausedMid ? "Resume" : (focusIsBreak ? "Start Break" : "Start Focus"));
  ui.focusExtend.hidden = !(focusRunning || focusPausedMid);
  ui.focusReset.disabled = !focusRunning && focusLeftS === focusTotalS;
  ui.focusPauseBreak.setAttribute("aria-checked", String(pauseOnBreak));
  [...ui.focusDots.children].forEach((dot, i) => dot.classList.toggle("done", i < focusCompleted));
  ui.focusDots.setAttribute("aria-label", `${focusCompleted} of 4 focus sessions completed`);

  ui.timerDialog.querySelectorAll("[data-focus-min]").forEach((b) => {
    const isBreakBtn = b.dataset.break === "true";
    b.classList.toggle("active", isBreakBtn === focusIsBreak && Number(b.dataset.focusMin) === focusMinutes);
  });

  ui.sleepClock.textContent = fmt(sleepLeftS);
  ui.sleepPhase.textContent = sleepRunning
    ? (sleepLeftS <= Math.min(SLEEP_FADE_S, sleepTotalS * 0.25) ? "Gently fading out…" : SLEEP_DESC)
    : SLEEP_DESC;
  ui.sleepToggle.textContent = sleepRunning ? "Cancel Sleep" : "Start Sleep";
  ui.sleepExtend.hidden = !sleepRunning;

  const anyActive = focusRunning || sleepRunning;
  ui.timerBtn.classList.toggle("active", anyActive);

  let nextPct = "0";
  if (focusRunning) {
    const pct = Math.max(0, Math.min(100, ((focusTotalS - focusLeftS) / Math.max(1, focusTotalS)) * 100));
    nextPct = (Math.round(pct * 2) / 2).toFixed(1);
    ui.fabWrap.classList.add("ring-on");
    ui.timerReadout.textContent = focusIsBreak ? `Break ${fmt(focusLeftS)}` : fmt(focusLeftS);
    ui.timerReadout.hidden = false;
    ui.standbyTimerLabel.textContent = focusIsBreak ? "Break" : "Focus";
    ui.standbyTimerTime.textContent = sleepRunning ? `${fmt(focusLeftS)}  ·  ☾ ${fmt(sleepLeftS)}` : fmt(focusLeftS);
    ui.standbyTimer.hidden = false;
  } else if (sleepRunning) {
    const pct = Math.max(0, Math.min(100, ((sleepTotalS - sleepLeftS) / Math.max(1, sleepTotalS)) * 100));
    nextPct = (Math.round(pct * 2) / 2).toFixed(1);
    ui.fabWrap.classList.add("ring-on");
    ui.timerReadout.textContent = `☾ ${fmt(sleepLeftS)}`;
    ui.timerReadout.hidden = false;
    ui.standbyTimerLabel.textContent = "Sleep";
    ui.standbyTimerTime.textContent = `☾ ${fmt(sleepLeftS)}`;
    ui.standbyTimer.hidden = false;
  } else if (focusPausedMid) {
    const pct = Math.max(0, Math.min(100, ((focusTotalS - focusLeftS) / Math.max(1, focusTotalS)) * 100));
    nextPct = (Math.round(pct * 2) / 2).toFixed(1);
    ui.fabWrap.classList.add("ring-on");
    ui.timerReadout.textContent = focusIsBreak ? `Break ${fmt(focusLeftS)}` : fmt(focusLeftS);
    ui.timerReadout.hidden = false;
    ui.standbyTimerLabel.textContent = focusIsBreak ? "Break · Paused" : "Focus · Paused";
    ui.standbyTimerTime.textContent = fmt(focusLeftS);
    ui.standbyTimer.hidden = false;
  } else {
    ui.fabWrap.classList.remove("ring-on");
    ui.timerReadout.hidden = true;
    ui.standbyTimer.hidden = true;
  }
  if (nextPct !== lastRingPct) {
    lastRingPct = nextPct;
    ui.fabWrap.style.setProperty("--ring-pct", nextPct);
    ui.standbyTimer.style.setProperty("--ring-pct", nextPct);
    const n = Number(nextPct);
    if (n <= 0.5) ui.standbyTimer.dataset.at = "start";
    else if (n >= 99.5) ui.standbyTimer.dataset.at = "end";
    else delete ui.standbyTimer.dataset.at;
  }
}

function tickTimers() {
  const now = Date.now();
  if (focusRunning) {
    focusLeftS = Math.max(0, Math.ceil((focusEndsAt - now) / 1000));
    if (focusLeftS === 0) {
      focusRunning = false;
      focusEndsAt = 0;
      playFocusChime();
      const wasBreak = focusIsBreak;
      if (!wasBreak) {
        focusCompleted = (focusCompleted % 4) + 1;
        const isLong = focusCompleted === 4;
        focusIsBreak = true;
        focusMinutes = isLong ? 15 : 5;
        toast(isLong ? "4 sessions done · Time for a 15m long break" : "Focus complete · Time for a 5m break", 4200);
        if (pauseOnBreak && playing) pause();
      } else {
        if (focusCompleted >= 4) focusCompleted = 0;
        focusIsBreak = false;
        focusMinutes = focusWorkMinutes;
        toast("Break complete · Ready to focus", 4000);
      }
      focusTotalS = focusMinutes * 60;
      focusLeftS = focusTotalS;
      syncWakeLock();
    }
  }
  if (sleepRunning) {
    sleepLeftS = Math.max(0, Math.ceil((sleepEndsAt - now) / 1000));
    const fadeS = Math.min(SLEEP_FADE_S, sleepTotalS * 0.25);
    if (sleepLeftS === 0) {
      sleepRunning = false;
      sleepEndsAt = 0;
      // Stop ambient nodes immediately while sleepScale is still 0 so restoring scale never blips.
      AMBIENT_LAYERS.forEach((l) => stopAmbientLayer(l.id, true));
      pause();
      setSleepVisuals(0, 1);
      sleepLeftS = sleepTotalS;
      toast("Sleep timer finished", 3000);
    } else if (sleepLeftS <= fadeS) {
      const ratio = sleepLeftS / Math.max(1, fadeS);
      setSleepVisuals((1 - ratio) * 0.78, ratio * ratio);
    }
  }
  renderTimerUI();
  ensureTimerTick();
}

function ensureTimerTick() {
  if (!focusRunning && !sleepRunning) {
    clearInterval(timerInterval);
    timerInterval = null;
    return;
  }
  if (timerInterval) return;
  timerInterval = setInterval(tickTimers, 1000);
}

function setTimerTab(tab) {
  timerTab = tab;
  ui.tabFocus.classList.toggle("active", tab === "focus");
  ui.tabFocus.setAttribute("aria-selected", String(tab === "focus"));
  ui.tabSleep.classList.toggle("active", tab === "sleep");
  ui.tabSleep.setAttribute("aria-selected", String(tab === "sleep"));
  ui.panelFocus.hidden = tab !== "focus";
  ui.panelSleep.hidden = tab !== "sleep";
}

function openTimer() {
  if (ui.timerDialog.open) { ui.timerDialog.close(); return; }
  renderTimerUI();
  ui.timerDialog.showModal();
  ui.timerBtn.setAttribute("aria-expanded", "true");
  wake();
}

ui.timerBtn.addEventListener("click", openTimer);
ui.timerReadout.addEventListener("click", openTimer);
ui.tabFocus.addEventListener("click", () => setTimerTab("focus"));
ui.tabSleep.addEventListener("click", () => setTimerTab("sleep"));

ui.timerDialog.querySelectorAll("[data-focus-min]").forEach((btn) => {
  btn.addEventListener("click", () => {
    focusRunning = false;
    focusEndsAt = 0;
    focusMinutes = Number(btn.dataset.focusMin) || 25;
    focusIsBreak = btn.dataset.break === "true";
    if (!focusIsBreak) {
      focusWorkMinutes = focusMinutes;
      if (focusCompleted >= 4) focusCompleted = 0;
    }
    focusTotalS = focusMinutes * 60;
    focusLeftS = focusTotalS;
    ensureTimerTick();
    syncWakeLock();
    renderTimerUI();
  });
});

ui.focusToggle.addEventListener("click", () => {
  if (focusRunning) {
    const remaining = Math.max(0, Math.ceil((focusEndsAt - Date.now()) / 1000));
    if (remaining === 0) { tickTimers(); return; }
    focusLeftS = remaining;
    focusRunning = false;
    focusEndsAt = 0;
  } else {
    focusRunning = true;
    focusEndsAt = Date.now() + focusLeftS * 1000;
    if (!playing && albums.length && !(focusIsBreak && pauseOnBreak)) play();
  }
  ensureTimerTick();
  syncWakeLock();
  renderTimerUI();
});

ui.focusExtend.addEventListener("click", () => {
  if (!focusRunning && focusLeftS === focusTotalS) return;
  focusTotalS += 300;
  focusLeftS += 300;
  if (focusRunning) focusEndsAt += 300_000;
  renderTimerUI();
  toast(focusIsBreak ? "+5 min break" : "+5 min focus");
});

ui.focusReset.addEventListener("click", () => {
  focusRunning = false;
  focusEndsAt = 0;
  focusLeftS = focusTotalS;
  ensureTimerTick();
  syncWakeLock();
  renderTimerUI();
});

ui.focusPauseBreak.addEventListener("click", () => {
  pauseOnBreak = !pauseOnBreak;
  store.set("pauseOnBreak", pauseOnBreak);
  renderTimerUI();
});

ui.timerDialog.querySelectorAll("[data-sleep-min]").forEach((btn) => {
  btn.addEventListener("click", () => {
    sleepMinutes = Number(btn.dataset.sleepMin) || 30;
    sleepTotalS = sleepMinutes * 60;
    sleepLeftS = sleepTotalS;
    ui.timerDialog.querySelectorAll("[data-sleep-min]").forEach((b) => b.classList.toggle("active", b === btn));
    if (sleepRunning) {
      sleepEndsAt = Date.now() + sleepLeftS * 1000;
      setSleepVisuals(0, 1);
    }
    renderTimerUI();
  });
});

ui.sleepToggle.addEventListener("click", () => {
  if (sleepRunning) {
    sleepRunning = false;
    sleepEndsAt = 0;
    sleepLeftS = sleepTotalS;
    setSleepVisuals(0, 1);
    toast("Sleep timer cancelled");
  } else {
    sleepRunning = true;
    sleepTotalS = sleepMinutes * 60;
    sleepLeftS = sleepTotalS;
    sleepEndsAt = Date.now() + sleepLeftS * 1000;
    if (!playing && albums.length) play();
    toast(`Sleep timer · ${sleepMinutes}m`);
  }
  ensureTimerTick();
  renderTimerUI();
});

ui.sleepExtend.addEventListener("click", () => {
  if (!sleepRunning) return;
  sleepTotalS += 300;
  sleepLeftS += 300;
  sleepEndsAt += 300_000;
  const fadeS = Math.min(SLEEP_FADE_S, sleepTotalS * 0.25);
  if (sleepLeftS > fadeS) setSleepVisuals(0, 1);
  else {
    const ratio = sleepLeftS / Math.max(1, fadeS);
    setSleepVisuals((1 - ratio) * 0.78, ratio * ratio);
  }
  renderTimerUI();
  toast("+5 min sleep");
});

ui.timerDialog.addEventListener("close", () => {
  ui.timerBtn.setAttribute("aria-expanded", "false");
  wake();
});
ui.timerDialog.addEventListener("click", (e) => { if (e.target === ui.timerDialog) ui.timerDialog.close(); });

// ------------------------------------------------------------------- toast ---

let toastTimer;
function toast(content, ms = 1800) {
  hidePostcard();
  ui.toast.replaceChildren();
  if (typeof content === "string") ui.toast.textContent = content;
  else ui.toast.append(content);
  ui.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove("show"), ms);
}

function showShortcuts() {
  if (ui.shortcutsDialog.open) { ui.shortcutsDialog.close(); return; }
  if (isModalOpen()) return;
  ui.shortcutsDialog.showModal();
  wake();
}
ui.shortcutsClose.addEventListener("click", () => ui.shortcutsDialog.close());
ui.shortcutsDialog.addEventListener("close", wake);
ui.shortcutsDialog.addEventListener("click", (e) => { if (e.target === ui.shortcutsDialog) ui.shortcutsDialog.close(); });

// -------------------------------------------------------------- shortcuts ---

function toggleFullscreen() {
  const el = document.documentElement;
  if (document.fullscreenElement) document.exitFullscreen?.();
  else if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
  else toast("Fullscreen isn't available here");
}

ui.play.addEventListener("click", togglePlay);
ui.next.addEventListener("click", () => { if (busy) return; if (!playing) setPlaying(true); advance({ crossfade: true }); });
ui.prev.addEventListener("click", previous);
ui.mute.addEventListener("click", toggleMute);

document.addEventListener("keydown", (e) => {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  // Allow `?` to toggle the shortcuts sheet closed as well.
  if (key === "?" && ui.shortcutsDialog.open && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    ui.shortcutsDialog.close();
    return;
  }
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
    r: toggleRepeat,
    s: cycleStation,
    c: driftScene,
    l: () => toggleFavorite(),
    q: openLiner,
    a: () => (e.shiftKey ? toggleAmbientPower() : openAmbient()),
    t: openTimer,
    m: toggleMute,
    x: toggleSfx,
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
  const bind = (name, fn) => { try { ms.setActionHandler(name, fn); } catch {} };
  bind("play", play);
  bind("pause", pause);
  bind("nexttrack", () => { if (busy) return; if (!playing) setPlaying(true); advance(); });
  bind("previoustrack", previous);
  // Register seekto (scrubbing) but omit seekbackward/seekforward so iOS keeps Previous/Next track buttons on the lock screen.
  bind("seekto", (e) => {
    const d = deck();
    if (!d || !Number.isFinite(d.duration) || typeof e.seekTime !== "number") return;
    const t = Math.max(0, Math.min(d.duration, e.seekTime));
    if (e.fastSeek && typeof d.fastSeek === "function") d.fastSeek(t);
    else d.currentTime = t;
    renderProgress();
    syncMediaPosition(true);
  });
}

/** Swipe down from the top of a mobile bottom sheet (<=720px) to dismiss it smoothly. */
function attachSheetSwipe(dialog) {
  let startY = 0;
  let startX = 0;
  let startT = 0;
  let dy = 0;
  let active = false;
  let decided = false;

  const resetStyles = () => {
    dialog.classList.remove("sheet-dragging", "sheet-spring", "sheet-dismiss");
    dialog.style.transform = "";
    dialog.style.opacity = "";
  };

  dialog.addEventListener("close", resetStyles);

  dialog.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1 || !matchMedia("(max-width: 720px)").matches) return;
    if (e.target instanceof HTMLInputElement && e.target.type === "range") return;
    if (dialog.scrollTop > 1) return;
    startY = e.touches[0].clientY;
    startX = e.touches[0].clientX;
    startT = performance.now();
    dy = 0;
    active = true;
    decided = false;
  }, { passive: true });

  dialog.addEventListener("touchmove", (e) => {
    if (!active || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    dy = e.touches[0].clientY - startY;
    if (!decided) {
      if (Math.abs(dy) < 6 && Math.abs(dx) < 6) return;
      if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) { active = false; return; }
      decided = true;
      dialog.classList.remove("sheet-spring");
      dialog.classList.add("sheet-dragging");
    }
    if (dy > 0) {
      e.preventDefault();
      dialog.style.transform = `translateY(${dy.toFixed(1)}px)`;
      dialog.style.opacity = String(Math.max(0.45, 1 - dy / 420));
    }
  }, { passive: false });

  const finish = (cancelled) => {
    if (!active) return;
    active = false;
    if (!decided) return;
    const elapsed = Math.max(1, performance.now() - startT);
    const vel = dy / elapsed;
    dialog.classList.remove("sheet-dragging");
    if (!cancelled && (dy > 85 || (dy > 36 && vel > 0.55))) {
      dialog.classList.add("sheet-dismiss");
      setTimeout(() => { if (dialog.open) dialog.close(); }, 180);
    } else {
      dialog.classList.add("sheet-spring");
      dialog.style.transform = "";
      dialog.style.opacity = "";
    }
  };
  dialog.addEventListener("touchend", () => finish(false));
  dialog.addEventListener("touchcancel", () => finish(true));
}

[ui.picker, ui.liner, ui.ambientDialog, ui.timerDialog, ui.shortcutsDialog].forEach(attachSheetSwipe);

// -------------------------------------------------------------------- boot ---

async function boot() {
  renderMute();
  renderRepeatUI();
  renderSfxToggle();
  buildAmbientSliders();
  if (ambientNycLive && ambientEnabled) syncNycAmbient();
  renderTimerUI();
  applyTonalScheme(hexToSeed(config.defaultColor));
  drawProgress(0);
  try {
    const [cfg, lib, sc] = await Promise.all([
      fetch("/config.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      loadLibrary(),
      loadScenes(),
      loadAmbientFiles(),
    ]);
    config = { ...config, ...cfg };
    albums = lib;
    // Optional friendly names from config.json; otherwise the folder name, title-cased.
    scenes = sc.map((s) => ({ ...s, label: config.scenes?.[s.id] || s.label }))
      .sort((a, b) => a.label.localeCompare(b.label));
    if (station === FAVS && !favoriteTracks().length) station = ALL;
    else if (station !== ALL && station !== NYC && station !== FAVS && !albums.some((a) => a.name === station)) station = ALL;
    if (sceneChoice !== AUTO && !scenes.some((s) => s.id === sceneChoice)) sceneChoice = AUTO;
    renderStationPill();
    applyScene();
    fetchNycWeather();
    const savedSrc = store.get("lastTrack", null);
    const restored = savedSrc && tracksFor(station).find((t) => t.src === savedSrc);
    if (restored) {
      current = restored;
      showTrack(restored, { restore: true });
    } else if (station !== ALL && station !== NYC && station !== FAVS) {
      showCover(coverFor(station), colorFor(station));
    } else {
      applyTonalScheme(hexToSeed(config.defaultColor));
    }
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
