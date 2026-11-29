// Morse flash decoder: brightness samples in, text out.
// Pure logic (no DOM) so it can be unit-tested with Node.

export const MORSE = {
  A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.", H: "....",
  I: "..", J: ".---", K: "-.-", L: ".-..", M: "--", N: "-.", O: "---", P: ".--.",
  Q: "--.-", R: ".-.", S: "...", T: "-", U: "..-", V: "...-", W: ".--", X: "-..-",
  Y: "-.--", Z: "--..",
  0: "-----", 1: ".----", 2: "..---", 3: "...--", 4: "....-", 5: ".....",
  6: "-....", 7: "--...", 8: "---..", 9: "----.",
  ".": ".-.-.-", ",": "--..--", "?": "..--..", "'": ".----.", "!": "-.-.--",
  "/": "-..-.", "(": "-.--.", ")": "-.--.-", "&": ".-...", ":": "---...",
  ";": "-.-.-.", "=": "-...-", "+": ".-.-.", "-": "-....-", "_": "..--.-",
  '"': ".-..-.", "$": "...-..-", "@": ".--.-.",
};
const REVERSE = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));
const PROSIGNS = { "...---...": "<SOS>", "-.-.-": "<CT>", "...-.-": "<SK>", "........": "<ERR>" };

export function decodeSymbol(code) {
  return REVERSE[code] ?? PROSIGNS[code] ?? "�";
}

export function encode(text) {
  return text.toUpperCase().split(/\s+/).filter(Boolean)
    .map((w) => [...w].filter((c) => MORSE[c]).map((c) => MORSE[c]).join(" "))
    .filter(Boolean).join(" / ");
}

export function decodeMorse(morse) {
  return morse.split("/").map((w) => w.trim().split(/\s+/).filter(Boolean)
    .map(decodeSymbol).join("")).filter(Boolean).join(" ");
}

// ---------------------------------------------------------------- threshold

export function otsu(values, bins = 64) {
  let lo = Infinity, hi = -Infinity;
  for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!(hi - lo > 1e-6)) return { threshold: lo, contrast: 0 };
  const hist = new Float64Array(bins);
  const scale = (bins - 1e-9) / (hi - lo);
  for (const v of values) hist[Math.floor((v - lo) * scale)]++;
  const width = (hi - lo) / bins;
  let total = 0, sumAll = 0;
  for (let i = 0; i < bins; i++) { total += hist[i]; sumAll += hist[i] * (lo + (i + 0.5) * width); }
  let w0 = 0, s0 = 0, best = -1, bestI = 0;
  for (let i = 0; i < bins - 1; i++) {
    w0 += hist[i]; s0 += hist[i] * (lo + (i + 0.5) * width);
    const w1 = total - w0;
    if (w0 === 0 || w1 === 0) continue;
    const m0 = s0 / w0, m1 = (sumAll - s0) / w1;
    const between = w0 * w1 * (m0 - m1) ** 2;
    if (between > best) { best = between; bestI = i; }
  }
  // Otsu leans toward the dominant (usually dark) class; refine to the
  // midpoint between the two class means (iterative ISODATA).
  let threshold = lo + (bestI + 1) * width, contrast = 0;
  for (let iter = 0; iter < 10; iter++) {
    let a = 0, na = 0, b = 0, nb = 0;
    for (const v of values) { if (v > threshold) { a += v; na++; } else { b += v; nb++; } }
    if (!na || !nb) break;
    contrast = a / na - b / nb;
    const next = (a / na + b / nb) / 2;
    if (Math.abs(next - threshold) < 1e-3) break;
    threshold = next;
  }
  return { threshold, contrast };
}

// ---------------------------------------------------------------- timing

function twoMeansLog(durations) {
  const d = durations.map(Math.log);
  let c0 = Math.min(...d), c1 = Math.max(...d);
  if (c1 - c0 < 1e-9) return { short: Math.exp(c0), long: Math.exp(c0), isLong: d.map(() => false) };
  let isLong = [];
  for (let iter = 0; iter < 50; iter++) {
    isLong = d.map((x) => Math.abs(x - c1) < Math.abs(x - c0));
    let s0 = 0, n0 = 0, s1 = 0, n1 = 0;
    d.forEach((x, i) => { if (isLong[i]) { s1 += x; n1++; } else { s0 += x; n0++; } });
    const nc0 = n0 ? s0 / n0 : c0, nc1 = n1 ? s1 / n1 : c1;
    if (Math.abs(nc0 - c0) < 1e-9 && Math.abs(nc1 - c1) < 1e-9) break;
    c0 = nc0; c1 = nc1;
  }
  return { short: Math.exp(c0), long: Math.exp(c1), isLong };
}

/** Estimate seconds-per-unit from runs [{on, duration}]. */
export function estimateTiming(runs, wpm = 0) {
  if (wpm > 0) { const unit = 1.2 / wpm; return { unit, split: 2 * unit, wpm }; }
  const on = runs.filter((r) => r.on).map((r) => r.duration);
  const off = runs.filter((r) => !r.on).map((r) => r.duration);
  if (!on.length) return null;
  const { short, long, isLong } = twoMeansLog(on);
  let unit, split;
  if (long / short >= 2) {
    let sum = 0;
    on.forEach((x, i) => { sum += isLong[i] ? x / 3 : x; });
    unit = sum / on.length;
    split = Math.sqrt(short * long);
  } else {
    const elem = median(on);
    if (off.length && elem / twoMeansLog(off).short >= 2) unit = elem / 3; // all dashes
    else unit = elem; // all dots
    split = 2 * unit;
  }
  return { unit, split, wpm: 1.2 / unit };
}

function median(a) {
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Turn runs into Morse + text. `openRun` is the run still in progress
 * (used so a letter appears as soon as its trailing gap is long enough).
 */
export function runsToText(runs, opts = {}, openRun = null) {
  const { wpm = 0, letterGap = 2, wordGap = 5, segmentGap = 5 } = opts;
  // Drop leading idle.
  let i = 0;
  while (i < runs.length && !runs[i].on) i++;
  const active = runs.slice(i);
  if (!active.length) return { text: "", morse: "", timing: null };

  // Split into transmissions at very long pauses; each gets its own timing
  // estimate when it has enough flashes (handles a sender changing speed).
  const segments = [[]];
  for (const r of active) {
    if (!r.on && r.duration >= segmentGap) segments.push([]);
    else segments[segments.length - 1].push(r);
  }
  const globalTiming = estimateTiming(active, wpm);
  const morseParts = [], textParts = [];
  let lastTiming = globalTiming;
  segments.forEach((seg, si) => {
    if (!seg.length) return;
    const nOn = seg.filter((r) => r.on).length;
    const timing = wpm > 0 || nOn < 8 ? globalTiming : estimateTiming(seg, wpm);
    lastTiming = timing;
    let code = "";
    seg.forEach((r) => {
      if (r.on) code += r.duration >= timing.split ? "-" : ".";
      else {
        const u = r.duration / timing.unit;
        code += u >= wordGap ? " / " : u >= letterGap ? " " : "";
      }
    });
    const isLast = si === segments.length - 1;
    if (isLast && openRun && !openRun.on) {
      const u = openRun.duration / timing.unit;
      if (u >= wordGap) code += " / ";
      else if (u >= letterGap) code += " ";
    }
    morseParts.push(code.trim());
    textParts.push(completedText(code, isLast && !!openRun));
  });
  return { text: textParts.join(" "), morse: morseParts.join(" / "), timing: lastTiming };
}

// While receiving, the final letter may be incomplete: show it as pending.
function completedText(code, live) {
  if (!live) return decodeMorse(code);
  const endsWithGap = /\s$/.test(code);
  const t = decodeMorse(code);
  if (endsWithGap || !code.trim()) return t + (/\/\s*$/.test(code) ? " " : "");
  return t.slice(0, -1) + (t ? "…" : "");
}

// ---------------------------------------------------------------- streaming

/**
 * Feed (time seconds, brightness) samples; keeps an adaptive threshold
 * over a sliding window and records ON/OFF runs.
 */
export class FlashDetector {
  constructor(opts = {}) {
    this.opts = { window: 12, minContrast: 12, hysteresis: 0.15, minRun: 0, ...opts };
    this.reset();
  }

  reset() {
    this.samples = []; // recent {t, v}
    this.runs = [];
    this.state = false;
    this.runStart = null;
    this.threshold = null;
    this.contrast = 0;
    this.lastT = null;
  }

  /** Forget brightness history (e.g. after the measured region moves). */
  resetWindow() { this.samples = []; }

  get signalOk() { return this.contrast >= this.opts.minContrast; }

  push(t, v) {
    this.samples.push({ t, v });
    const cutoff = t - this.opts.window;
    while (this.samples.length && this.samples[0].t < cutoff) this.samples.shift();
    const r = otsu(this.samples.map((s) => s.v));
    this.threshold = r.threshold; this.contrast = r.contrast;
    if (this.runStart === null) this.runStart = t;
    let next = this.state;
    if (!this.signalOk) next = false;
    else {
      const band = (this.opts.hysteresis * this.contrast) / 2;
      if (this.state && v < this.threshold - band) next = false;
      else if (!this.state && v > this.threshold + band) next = true;
    }
    if (next !== this.state) {
      const duration = t - this.runStart;
      const prev = this.runs[this.runs.length - 1];
      if (duration < this.opts.minRun && prev) {
        // Glitch: absorb into the previous run (which has the new state).
        this.runs.pop();
        this.runStart = prev.start;
      } else {
        this.runs.push({ on: this.state, start: this.runStart, duration });
        this.runStart = t;
      }
      this.state = next;
      if (this.runs.length > 4000) this.runs.splice(0, 1000);
    }
    this.lastT = t;
    return next;
  }

  openRun() {
    if (this.runStart === null || this.lastT === null) return null;
    return { on: this.state, start: this.runStart, duration: this.lastT - this.runStart };
  }

  /** Completed runs plus the open run if it is ON (so a dash in progress counts once it ends). */
  decode(opts = {}) {
    return runsToText(this.runs, opts, this.openRun());
  }
}
