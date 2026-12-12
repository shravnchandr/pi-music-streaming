// Lofi player: shuffles albums served by Caddy from /music/, crossfades where
// the browser allows it, and shuffles parts of a scene from /video/ behind everything.

const CROSSFADE_S = 4;
const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|opus|flac|wav)$/i;
const VIDEO_EXT = /\.(mp4|webm)$/i;
const ALL = "__all__";
const AUTO = "__auto__";

const $ = (id) => document.getElementById(id);
const ui = {
  station: $("station"), stationName: $("station-name"), picker: $("picker"),
  stationList: $("station-list"), sceneH: $("scene-h"), sceneList: $("scene-list"),
  now: $("now"), cover: $("cover"), title: $("title"), artist: $("artist"),
  prev: $("prev"), play: $("play"), next: $("next"),
  seek: $("seek"), elapsed: $("elapsed"), duration: $("duration"),
  volume: $("volume"), mute: $("mute"), vol: $("vol"),
  status: $("status"), videoToggle: $("video-toggle"),
  clock: $("clock"), whisperTitle: $("whisper-title"), toast: $("toast"),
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

// iOS ignores HTMLMediaElement.volume: no crossfades and no volume slider there.
const canFade = (() => { const a = new Audio(); a.volume = 0.5; return a.volume === 0.5; })();
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

let config = { albums: {}, defaultColor: "#f4c98b", zenAfterSeconds: 7 };
const colorFor = (album) => config.albums?.[album]?.color ?? config.defaultColor;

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
let current = null;
let playing = false;

function tracksFor(choice) {
  return choice === ALL ? albums.flatMap((a) => a.tracks) : (albums.find((a) => a.name === choice)?.tracks ?? []);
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

// ----------------------------------------------------------------- volume ---

let master = store.get("volume", 0.8);
let muted = store.get("muted", false);

const decks = canFade ? [new Audio(), new Audio()] : [new Audio()];
decks.forEach((d) => { d.preload = "auto"; d.level = 1; });
let active = 0;
const deck = () => decks[active];
const fadeTimers = new Map();

function applyVolume(d) {
  if (canFade) d.volume = Math.max(0, Math.min(1, d.level * (muted ? 0 : master)));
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
  toast(muted ? "Muted" : `Volume ${Math.round(master * 100)}%`);
}

function renderVolume() {
  const shown = muted ? 0 : master;
  ui.vol.value = String(Math.round(shown * 100));
  ui.vol.style.setProperty("--p", `${shown * 100}%`);
  ui.mute.setAttribute("aria-pressed", String(muted || master === 0));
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

// ----------------------------------------------------------------- player ---

let errorStreak = 0;
let busy = false;

async function start(track, { crossfade = false, record = true } = {}) {
  if (busy || !track) {
    if (!track) setStatus("No music found on the Pi.");
    return;
  }
  busy = true;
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
      showTrack(track);
    };

    incoming.src = track.src;
    incoming.level = useFade ? 0 : 1;
    applyVolume(incoming);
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
    }
    commit();
    errorStreak = 0;
    setStatus("");

    if (useFade) {
      active = 1 - active;
      fade(incoming, "in", CROSSFADE_S);
      fade(outgoing, "out", CROSSFADE_S).then(() => { if (outgoing !== deck()) stopDeck(outgoing); });
    }
  } catch (err) {
    if (err?.name === "NotAllowedError") setPlaying(false);
    else if (err?.name !== "AbortError") onTrackError();
  } finally {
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
      advance({ crossfade: true });
    }
  });
  d.addEventListener("durationchange", () => { if (d === deck()) renderProgress(); });
  d.addEventListener("ended", () => { if (d === deck() && playing) advance(); });
  d.addEventListener("error", () => { if (d === deck() && playing && d.getAttribute("src")) onTrackError(); });
});

async function play() {
  setPlaying(true);
  if (!current) return advance();
  const d = deck();
  decks.forEach((x) => { if (x !== d) stopDeck(x); });
  clearInterval(fadeTimers.get(d));
  d.level = 1;
  applyVolume(d);
  try { await d.play(); } catch { advance(); }
}

function pause() {
  setPlaying(false);
  decks.forEach((d) => (d === deck() ? (clearInterval(fadeTimers.get(d)), d.pause()) : stopDeck(d)));
}

const togglePlay = () => (playing ? pause() : play());

function setPlaying(on) {
  playing = on;
  ui.play.classList.toggle("playing", on);
  ui.play.setAttribute("aria-label", on ? "Pause" : "Play");
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = on ? "playing" : "paused";
  wake();
}

// --------------------------------------------------------------- progress ---

let dragging = false;
const fmt = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "0:00");

function renderProgress() {
  if (dragging) return;
  const d = deck();
  const pct = d.duration ? (d.currentTime / d.duration) * 100 : 0;
  ui.seek.value = String(Math.round(pct * 10));
  ui.seek.style.setProperty("--p", `${pct}%`);
  ui.elapsed.textContent = fmt(d.currentTime);
  ui.duration.textContent = fmt(d.duration);
}

ui.seek.addEventListener("input", () => {
  dragging = true;
  ui.seek.classList.add("dragging");
  ui.seek.parentElement.classList.add("dragging");
  const pct = Number(ui.seek.value) / 10;
  ui.seek.style.setProperty("--p", `${pct}%`);
  ui.elapsed.textContent = fmt((pct / 100) * (deck().duration || 0));
});
ui.seek.addEventListener("change", () => {
  const d = deck();
  if (d.duration) d.currentTime = (Number(ui.seek.value) / 1000) * d.duration;
  dragging = false;
  ui.seek.classList.remove("dragging");
  ui.seek.parentElement.classList.remove("dragging");
  renderProgress();
});

// --------------------------------------------------------------- now playing ---

function setStatus(text) { ui.status.textContent = text; }

function showTrack(track) {
  const showAlbum = station === ALL;
  ui.title.textContent = track.title;
  ui.artist.replaceChildren(document.createTextNode(track.artist || track.album));
  if (showAlbum && track.artist) {
    const tag = document.createElement("span");
    tag.className = "album-tag";
    tag.textContent = ` · ${track.album}`;
    ui.artist.append(tag);
  }
  ui.whisperTitle.textContent = track.artist ? `${track.title} — ${track.artist}` : track.title;
  document.title = `${track.title} · Lofi`;
  document.documentElement.style.setProperty("--vibe", colorFor(track.album));
  showCover(coverFor(track.album));

  ui.now.classList.remove("swap");
  void ui.now.offsetWidth; // restart the animation
  ui.now.classList.add("swap");

  ui.seek.disabled = false;
  ui.seek.value = "0";
  ui.seek.style.setProperty("--p", "0%");
  ui.elapsed.textContent = "0:00";
  ui.duration.textContent = "0:00";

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

/** The small cover above the title, and the blurred backdrop when video is off. */
function showCover(src) {
  document.documentElement.style.setProperty("--cover", src ? `url("${src}")` : "none");
  document.body.classList.toggle("has-cover", Boolean(src));
  ui.cover.hidden = !src;
  if (src && ui.cover.getAttribute("src") !== src) ui.cover.src = src;
}

// ---------------------------------------------------------------- stations ---

function stationLabel(choice) { return choice === ALL ? "Shuffle everything" : choice; }

function renderStationPill() {
  ui.stationName.textContent = stationLabel(station);
  const dot = ui.station.querySelector(".dot");
  dot.classList.toggle("all", station === ALL);
  dot.style.setProperty("--c", station === ALL ? "" : colorFor(station));
}

function listItem({ label, meta, current, lead, onPick }) {
  const li = document.createElement("li");
  const b = document.createElement("button");
  b.type = "button";
  b.setAttribute("aria-current", String(current));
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
  ui.stationList.replaceChildren(
    listItem({ label: "Shuffle everything", meta: `${total}`, current: station === ALL, lead: dot(null, true), onPick: () => pickStation(ALL) }),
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
  toast(stationLabel(station));
}

ui.station.addEventListener("click", () => {
  renderPicker();
  ui.picker.showModal();
  ui.station.setAttribute("aria-expanded", "true");
  ui.picker.querySelector('[aria-current="true"]')?.focus();
  wake();
});
ui.picker.addEventListener("close", () => { ui.station.setAttribute("aria-expanded", "false"); wake(); });
// Clicking outside the sheet (on the dialog's backdrop) closes it.
ui.picker.addEventListener("click", (e) => { if (e.target === ui.picker) ui.picker.close(); });

// ------------------------------------------------------------------ scenes ---

let videoOn = store.get("video", !reducedMotion);

// Each part remembers its scene's poster (for the video-off backdrop and lock screen).
const posterOf = new Map();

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
}

function pickScene(id) {
  sceneChoice = id;
  store.set("scene", id);
  applyScene();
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
  scenes.forEach((s) => s.parts.forEach((p) => posterOf.set(p, s.poster)));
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

// --------------------------------------------------------------------- zen ---

let zenTimer;

function enterZen() {
  if (!playing || ui.picker.open) return;
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  document.body.classList.add("zen");
}

function wake() {
  clearTimeout(zenTimer);
  document.body.classList.remove("zen");
  if (playing && !ui.picker.open) zenTimer = setTimeout(enterZen, (config.zenAfterSeconds ?? 7) * 1000);
}

function toggleZen() {
  if (document.body.classList.contains("zen")) wake();
  else { clearTimeout(zenTimer); if (playing) enterZen(); else toast("Zen mode starts while music plays"); }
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
    wake();
  }, { passive: true });
});

function tickClock() {
  ui.clock.textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
tickClock();
setInterval(tickClock, 10_000);

// ------------------------------------------------------------------- toast ---

let toastTimer;
function toast(content, ms = 1600) {
  ui.toast.replaceChildren();
  if (typeof content === "string") ui.toast.textContent = content;
  else ui.toast.append(content);
  ui.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove("show"), ms);
}

function showShortcuts() {
  const frag = document.createDocumentFragment();
  const keys = [["Space", "play"], ["N", "next"], ["←", "prev"], ["↑↓", "volume"], ["M", "mute"], ["V", "video"], ["F", "fullscreen"], ["Z", "zen"]];
  keys.forEach(([k, label], i) => {
    const kbd = document.createElement("kbd");
    kbd.textContent = k;
    frag.append(kbd, `${label}${i < keys.length - 1 ? "  ·  " : ""}`);
  });
  toast(frag, 4500);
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
  // Z decides for itself whether to wake or doze; waking first would always re-enter zen.
  if (key !== "z" || e.metaKey || e.ctrlKey || e.altKey) wake();
  if (ui.picker.open || e.metaKey || e.ctrlKey || e.altKey) return;
  const onRange = e.target instanceof HTMLInputElement && e.target.type === "range";
  const onButton = e.target instanceof HTMLButtonElement;

  const actions = {
    " ": () => !onButton && togglePlay(),
    n: () => ui.next.click(),
    ArrowRight: () => !onRange && ui.next.click(),
    p: previous,
    ArrowLeft: () => !onRange && previous(),
    ArrowUp: () => !onRange && canFade && setMaster(master + 0.05, { announce: true }),
    ArrowDown: () => !onRange && canFade && setMaster(master - 0.05, { announce: true }),
    m: () => canFade && toggleMute(),
    v: toggleVideo,
    f: toggleFullscreen,
    z: toggleZen,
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
  if (canFade) { ui.volume.hidden = false; renderVolume(); }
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
    if (station !== ALL && !albums.some((a) => a.name === station)) station = ALL;
    if (sceneChoice !== AUTO && !scenes.some((s) => s.id === sceneChoice)) sceneChoice = AUTO;
    renderStationPill();
    applyScene();
    document.documentElement.style.setProperty("--vibe", station === ALL ? config.defaultColor : colorFor(station));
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
