import { FlashDetector, encode } from "./decoder.js?release=1.0.0-20261202-2";
import { setupUpdates } from "./update.js?release=1.0.0-20261202-2";

const SYNC_APP = "morse-flash-reader"; // Settings Hub app id (settings-hub-loader.js)

const $ = (id) => document.getElementById(id);
const video = $("video"), overlay = $("overlay"), graph = $("graph");
const statusEl = $("status"), outputEl = $("output"), morseEl = $("morse"), hintEl = $("hint");

// Frames are downscaled to this width for analysis.
const SAMPLE_W = 320;
const GRAPH_SECONDS = 8;

const DEFAULT_SETTINGS = { mode: "auto", wpm: 0, minContrast: 12, minRun: 0, sendText: "SOS", sendWpm: 8 };
const SETTINGS_KEY = "morse-settings-v1";
const settings = loadSettings();
function loadSettings() {
  try {
    const own = JSON.parse(localStorage.getItem(SETTINGS_KEY));
    if (own) return { ...DEFAULT_SETTINGS, ...own };
    // Settings kept by the sync library before this app stored its own.
    const synced = JSON.parse(localStorage.getItem(`settingsHub.app.${SYNC_APP}`));
    if (synced?.data) return { ...DEFAULT_SETTINGS, ...synced.data };
  } catch { /* storage unavailable or corrupt: use defaults */ }
  return { ...DEFAULT_SETTINGS };
}
let settingsSaved = true;
function storeSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    settingsSaved = true;
  } catch {
    settingsSaved = false;
  }
}
const saveSettings = () => { storeSettings(); globalThis.SettingsHub?.changed(SYNC_APP); };
const det = new FlashDetector({ minContrast: settings.minContrast });

let stream = null, running = false, wakeLock = null;
let sampleCanvas, sctx, W = 0, H = 0, lum = null;
let roi = null; // {cx, cy, r} in sample pixels
let tapPoint = null;
let emaMean = null, emaSq = null, lastRelocate = 0;
const history = []; // {t, v, on}
const REPLAY_SECONDS = 4;
const recent = []; // {t, frame} luminance frames for replay
let frameTimes = [];
let lastUiUpdate = 0;
let t0 = null;

// ------------------------------------------------------------------ camera

async function startCamera() {
  $("camError").hidden = true;
  if (!navigator.mediaDevices?.getUserMedia) {
    return showCamError("This browser cannot access the camera. Open the page in Safari over https.");
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 }, height: { ideal: 720 },
        frameRate: { ideal: 60, min: 24 },
      },
    });
  } catch (e) {
    try { // retry without the frame-rate constraint
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" } } });
    } catch (e2) {
      return showCamError(e2.name === "NotAllowedError"
        ? "Camera permission was denied. Allow camera access for this site in Settings › Safari › Camera, then reload."
        : `Could not start the camera (${e2.name || e2}).`);
    }
  }
  video.srcObject = stream;
  await video.play().catch(() => {});
  await new Promise((r) => (video.videoWidth ? r() : video.addEventListener("loadedmetadata", r, { once: true })));

  const vw = video.videoWidth, vh = video.videoHeight;
  $("viewer").style.aspectRatio = `${vw} / ${vh}`;
  W = SAMPLE_W; H = Math.round((SAMPLE_W * vh) / vw);
  sampleCanvas = document.createElement("canvas");
  sampleCanvas.width = W; sampleCanvas.height = H;
  sctx = sampleCanvas.getContext("2d", { willReadFrequently: true });
  lum = new Float32Array(W * H);
  emaMean = new Float32Array(W * H);
  emaSq = new Float32Array(W * H);
  roi = null; varFrames = 0;
  resetSession();

  $("startPane").hidden = true;
  $("stopBtn").disabled = false;
  running = true;
  requestWakeLock();
  scheduleFrame(++loopId);
}

/** Start decoding from scratch: clears text and every time-based state. */
function resetSession() {
  det.reset();
  history.length = 0;
  recent.length = 0;
  frameTimes = [];
  t0 = null;
  lastUiUpdate = -Infinity;
  lastRelocate = -Infinity;
  outputEl.textContent = "";
  morseEl.textContent = "";
}

function showCamError(msg) {
  const el = $("camError");
  el.textContent = msg; el.hidden = false;
}

function stopCamera() {
  running = false;
  loopId++; // invalidate any frame callback still pending for the old stream
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
  $("startPane").hidden = false;
  $("stopBtn").disabled = true;
  wakeLock?.release?.().catch(() => {});
  wakeLock = null;
  setStatus("Idle", "");
}

async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* optional */ }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && running) requestWakeLock();
});

// Each camera session gets its own loop id, so a callback left over from a
// previous session can never start a second processing loop.
let loopId = 0;
function scheduleFrame(id) {
  if (!running || id !== loopId) return;
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback((now) => onFrame(now, id));
  else requestAnimationFrame((now) => onFrame(now, id));
}

// ------------------------------------------------------------------ per frame

function onFrame(nowMs, id) {
  if (!running || id !== loopId) return;
  try { processFrame(nowMs / 1000); } catch (e) { console.error(e); }
  scheduleFrame(id);
}

function processFrame(now) {
  if (t0 === null) t0 = now;
  const t = now - t0;
  sctx.drawImage(video, 0, 0, W, H);
  const px = sctx.getImageData(0, 0, W, H).data;
  for (let i = 0, j = 0; i < lum.length; i++, j += 4) {
    lum[i] = 0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2];
  }
  if (settings.mode === "auto") {
    // Keep recent frames so the start of a message can be replayed once
    // the light is first found.
    recent.push({ t, frame: Uint8Array.from(lum) });
    while (recent.length && recent[0].t < t - REPLAY_SECONDS) recent.shift();
  }

  frameTimes.push(t);
  while (frameTimes.length && frameTimes[0] < t - 2) frameTimes.shift();

  let value;
  if (settings.mode === "peak") {
    roi = null;
    value = topMean(lum, null, 0.002);
  } else if (settings.mode === "tap") {
    roi = tapPoint ? { ...tapPoint } : null;
    value = roi ? topMean(lum, roi, 0.25) : topMean(lum, null, 0.002);
  } else {
    updateVarianceMap();
    if (t - lastRelocate > 0.5) { lastRelocate = t; relocate(); }
    value = roi ? topMean(lum, roi, 0.25) : topMean(lum, null, 0.002);
  }

  det.opts.minContrast = settings.minContrast;
  det.opts.minRun = settings.minRun / 1000;
  const on = det.push(t, value);
  history.push({ t, v: value, on });
  while (history.length && history[0].t < t - GRAPH_SECONDS) history.shift();

  drawOverlay(on);
  drawGraph(t);
  if (t - lastUiUpdate > 0.1) { lastUiUpdate = t; updateText(on); }
}

/** Mean of the brightest `fraction` of pixels, inside the ROI if given. */
function topMean(arr, r, fraction) {
  let vals;
  if (r) {
    const x0 = Math.max(0, Math.round(r.cx - r.r)), x1 = Math.min(W, Math.round(r.cx + r.r) + 1);
    const y0 = Math.max(0, Math.round(r.cy - r.r)), y1 = Math.min(H, Math.round(r.cy + r.r) + 1);
    vals = [];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) vals.push(arr[y * W + x]);
  } else vals = arr;
  const k = Math.max(3, Math.floor(vals.length * fraction));
  // Histogram-based top-k (fast for full frames).
  const hist = new Uint32Array(256);
  for (const v of vals) hist[v | 0]++;
  let need = k, sum = 0;
  for (let b = 255; b >= 0 && need > 0; b--) {
    const take = Math.min(need, hist[b]);
    sum += take * b; need -= take;
  }
  return sum / (k - need);
}

// Running per-pixel mean / mean-square (time constant ~4 s) to find the
// region whose brightness changes the most: the blinking light.
let varFrames = 0;
function updateVarianceMap() {
  varFrames++;
  const a = Math.max(0.008, 1 / varFrames); // plain average while warming up
  for (let i = 0; i < lum.length; i++) {
    const v = lum[i];
    emaMean[i] += a * (v - emaMean[i]);
    emaSq[i] += a * (v * v - emaSq[i]);
  }
}

function stdAt(x, y) {
  let s = 0, n = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const xx = x + dx, yy = y + dy;
    if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
    const i = yy * W + xx;
    s += Math.sqrt(Math.max(0, emaSq[i] - emaMean[i] * emaMean[i])); n++;
  }
  return s / n;
}

function relocate() {
  let best = 0, bx = 0, by = 0;
  for (let y = 1; y < H - 1; y += 2) for (let x = 1; x < W - 1; x += 2) {
    const i = y * W + x;
    const sd = emaSq[i] - emaMean[i] * emaMean[i];
    if (sd > best) { best = sd; bx = x; by = y; }
  }
  const bestStd = stdAt(bx, by);
  if (bestStd < 8) return; // nothing flashing strongly enough yet
  if (roi) {
    const cur = stdAt(Math.round(roi.cx), Math.round(roi.cy));
    const dist = Math.hypot(roi.cx - bx, roi.cy - by);
    if (dist < roi.r || bestStd < cur * 1.5) return; // keep current lock
  }
  const firstLock = !roi;
  roi = { cx: bx, cy: by, r: Math.max(6, Math.round(W * 0.03)) };
  if (firstLock && recent.length) {
    // Re-measure the buffered frames at the newly found light.
    det.reset();
    for (const f of recent.slice(0, -1)) det.push(f.t, topMean(f.frame, roi, 0.25));
  } else det.resetWindow();
}

// ------------------------------------------------------------------ drawing

function fitCanvas(c) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return dpr;
}

function drawOverlay(on) {
  const dpr = fitCanvas(overlay);
  const g = overlay.getContext("2d");
  g.clearRect(0, 0, overlay.width, overlay.height);
  if (!roi) return;
  const sx = overlay.width / W, sy = overlay.height / H;
  const x = (roi.cx - roi.r) * sx, y = (roi.cy - roi.r) * sy;
  const w = (2 * roi.r + 1) * sx, h = (2 * roi.r + 1) * sy;
  g.lineWidth = 2 * dpr;
  g.strokeStyle = on ? "#4ade80" : "rgba(255,209,102,.9)";
  g.strokeRect(x, y, w, h);
  if (on) { g.fillStyle = "rgba(74,222,128,.18)"; g.fillRect(x, y, w, h); }
}

function drawGraph(tNow) {
  const dpr = fitCanvas(graph);
  const g = graph.getContext("2d"), gw = graph.width, gh = graph.height;
  g.clearRect(0, 0, gw, gh);
  if (history.length < 2) return;
  let lo = Infinity, hi = -Infinity;
  for (const s of history) { lo = Math.min(lo, s.v); hi = Math.max(hi, s.v); }
  if (hi - lo < 20) { const m = (hi + lo) / 2; lo = m - 10; hi = m + 10; }
  const pad = 4 * dpr;
  const X = (t) => gw - ((tNow - t) / GRAPH_SECONDS) * gw;
  const Y = (v) => gh - pad - ((v - lo) / (hi - lo)) * (gh - 2 * pad);
  // ON shading
  g.fillStyle = "rgba(74,222,128,.15)";
  for (let i = 1; i < history.length; i++) {
    if (history[i - 1].on) g.fillRect(X(history[i - 1].t), 0, X(history[i].t) - X(history[i - 1].t) + 0.5, gh);
  }
  // threshold
  if (det.threshold !== null && det.signalOk) {
    g.strokeStyle = "rgba(255,209,102,.6)"; g.setLineDash([4 * dpr, 4 * dpr]); g.lineWidth = dpr;
    g.beginPath(); g.moveTo(0, Y(det.threshold)); g.lineTo(gw, Y(det.threshold)); g.stroke();
    g.setLineDash([]);
  }
  g.strokeStyle = "#e8ecf1"; g.lineWidth = 1.5 * dpr;
  g.beginPath();
  history.forEach((s, i) => (i ? g.lineTo(X(s.t), Y(s.v)) : g.moveTo(X(s.t), Y(s.v))));
  g.stroke();
}

function setStatus(text, cls) {
  statusEl.textContent = text;
  statusEl.className = "pill" + (cls ? " " + cls : "");
}

function updateText(on) {
  const res = det.decode({ wpm: settings.wpm });
  outputEl.textContent = res.text;
  morseEl.textContent = res.morse;
  $("wpmStat").textContent = res.timing ? res.timing.wpm.toFixed(1) : "–";
  const fps = frameTimes.length > 1 ? (frameTimes.length - 1) / (frameTimes.at(-1) - frameTimes[0]) : 0;
  $("fpsStat").textContent = fps ? fps.toFixed(0) : "–";
  $("contrastStat").textContent = det.contrast ? det.contrast.toFixed(0) : "–";

  if (!det.signalOk) setStatus("Looking for flashes…", "warn");
  else if (on) setStatus("Light ON", "lit");
  else setStatus("Receiving", "ok");

  if (settings.mode === "tap" && !tapPoint) showHint("Tap the light to lock onto it");
  else if (settings.mode === "auto" && !roi) showHint("Searching for a blinking light…");
  else hintEl.hidden = true;
}

function showHint(msg) { hintEl.textContent = msg; hintEl.hidden = false; }

// ------------------------------------------------------------------ controls

$("startBtn").addEventListener("click", async () => {
  const btn = $("startBtn");
  if (btn.disabled) return;
  btn.disabled = true; // ignore double taps while the camera starts
  try { await startCamera(); } finally { btn.disabled = false; }
});
$("stopBtn").addEventListener("click", stopCamera);
$("clearBtn").addEventListener("click", () => {
  resetSession();
});
$("copyBtn").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(outputEl.textContent);
    flashButton($("copyBtn"), "Copied");
  } catch { flashButton($("copyBtn"), "Copy failed"); }
});
function flashButton(btn, label) {
  const old = btn.textContent; btn.textContent = label;
  setTimeout(() => (btn.textContent = old), 1200);
}

document.querySelectorAll(".segmented button").forEach((b) =>
  b.addEventListener("click", () => { setMode(b.dataset.mode); saveSettings(); }));
function setMode(mode) {
  settings.mode = mode;
  document.querySelectorAll(".segmented button").forEach((b) =>
    b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
  roi = mode === "tap" && tapPoint ? { ...tapPoint } : null;
  det.resetWindow();
}

overlay.addEventListener("pointerdown", (e) => {
  if (!running) return;
  const rect = overlay.getBoundingClientRect();
  const cx = ((e.clientX - rect.left) / rect.width) * W;
  const cy = ((e.clientY - rect.top) / rect.height) * H;
  tapPoint = { cx, cy, r: Math.max(6, Math.round(W * 0.03)) };
  setMode("tap");
});

$("wpmSel").addEventListener("change", (e) => { settings.wpm = Number(e.target.value); saveSettings(); });
$("contrastRange").addEventListener("input", (e) => {
  settings.minContrast = Number(e.target.value);
  $("contrastOut").textContent = e.target.value;
  saveSettings();
});
$("minRunRange").addEventListener("input", (e) => {
  settings.minRun = Number(e.target.value);
  $("minRunOut").textContent = `${e.target.value} ms`;
  saveSettings();
});

/** Push the current settings into every control (on load and when another device changes them). */
function applySettingsToUI() {
  const wpmSel = $("wpmSel");
  wpmSel.value = String(settings.wpm);
  if (wpmSel.value !== String(settings.wpm)) { settings.wpm = 0; wpmSel.value = "0"; }
  $("contrastRange").value = settings.minContrast;
  $("contrastOut").textContent = settings.minContrast;
  $("minRunRange").value = settings.minRun;
  $("minRunOut").textContent = `${settings.minRun} ms`;
  $("sendText").value = settings.sendText;
  $("sendWpm").value = settings.sendWpm;
  setMode(settings.mode);
  updateSendPreview();
}

// ------------------------------------------------------------------ settings sync (Settings Hub)

globalThis.SettingsHub?.use({
  app: SYNC_APP,
  panel: "#syncPanel",
  getData: () => ({ ...settings }),
  applyData: (data) => { Object.assign(settings, DEFAULT_SETTINGS, data); storeSettings(); applySettingsToUI(); },
  describe: {
    title: "Morse Flash Reader",
    fields: {
      mode: { label: "Tracking mode", values: { auto: "Auto", tap: "Tap to lock", peak: "Brightest" } },
      wpm: { label: "Sending speed", unit: "WPM", values: { 0: "Auto-detect" } },
      minContrast: { label: "Minimum flash contrast" },
      minRun: { label: "Ignore blips shorter than", unit: "ms" },
      sendText: { label: "Test message" },
      sendWpm: { label: "Test message speed", unit: "WPM" },
    },
  },
}).catch(() => { /* sync unavailable: the app works on its own */ });

// ------------------------------------------------------------------ sender

const flasher = $("flasher");
let sendTimer = null;

function updateSendPreview() {
  $("sendMorse").textContent = encode($("sendText").value) || "–";
  $("sendWpmOut").textContent = `${$("sendWpm").value} WPM`;
}
$("sendText").addEventListener("input", () => { settings.sendText = $("sendText").value; updateSendPreview(); saveSettings(); });
$("sendWpm").addEventListener("input", () => { settings.sendWpm = Number($("sendWpm").value); updateSendPreview(); saveSettings(); });
applySettingsToUI();

function sendSchedule(text, wpm) {
  const unit = 1200 / wpm, out = [];
  let t = 800; // lead-in of darkness
  encode(text).split(" / ").forEach((word, wi, words) => {
    const letters = word.split(" ");
    letters.forEach((letter, li) => {
      [...letter].forEach((el, ei) => {
        const d = el === "." ? unit : 3 * unit;
        out.push([t, t + d]); t += d;
        if (ei < letter.length - 1) t += unit;
      });
      if (li < letters.length - 1) t += 3 * unit;
    });
    if (wi < words.length - 1) t += 7 * unit;
  });
  return { pulses: out, end: t + 800 };
}

$("sendBtn").addEventListener("click", () => {
  const { pulses, end } = sendSchedule($("sendText").value, Number($("sendWpm").value));
  if (!pulses.length) return;
  flasher.classList.add("show");
  const start = performance.now();
  const tick = (now) => {
    const t = now - start;
    if (t > end || !flasher.classList.contains("show")) return stopSend();
    const lit = pulses.some(([a, b]) => t >= a && t < b);
    flasher.style.background = lit ? "#fff" : "#000";
    sendTimer = requestAnimationFrame(tick);
  };
  sendTimer = requestAnimationFrame(tick);
});
function stopSend() {
  cancelAnimationFrame(sendTimer);
  flasher.classList.remove("show");
  flasher.style.background = "#000";
}
flasher.addEventListener("click", stopSend);

// ------------------------------------------------------------------ install as app

setupUpdates(() =>
  settingsSaved && !stream && !running && !$("startBtn").disabled &&
  !flasher.classList.contains("show") && !outputEl.textContent && !morseEl.textContent
);

const installCard = $("installCard"), installText = $("installText"), installBtn = $("installBtn");
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const dismissed = (() => { try { return localStorage.getItem("installDismissed") === "1"; } catch { return false; } })();
let deferredPrompt = null;

$("installDismiss").addEventListener("click", () => {
  installCard.hidden = true;
  try { localStorage.setItem("installDismissed", "1"); } catch { /* ignore */ }
});

if (!standalone && !dismissed) {
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (isIOS) {
    installText.innerHTML = "Install as an app: tap <b>Share</b>, then <b>Add to Home Screen</b>.";
    installCard.hidden = false;
  }
}

// Android / Chrome: offer the native install prompt.
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e;
  if (dismissed || standalone) return;
  installText.innerHTML = "Install <b>Morse Reader</b> on your home screen for full-screen, offline use.";
  installBtn.hidden = false;
  installCard.hidden = false;
});
installBtn.addEventListener("click", async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice.catch(() => {});
  deferredPrompt = null;
  installCard.hidden = true;
});
window.addEventListener("appinstalled", () => { installCard.hidden = true; });
