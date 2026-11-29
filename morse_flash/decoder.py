"""Turn a brightness-over-time signal into Morse code and text.

The pipeline is:

1. ``binarize``     - split brightness samples into ON/OFF with an automatic
                      (Otsu) threshold plus hysteresis so noise near the
                      threshold does not cause chatter.
2. ``to_runs``      - collapse the ON/OFF samples into runs with durations.
3. ``estimate_timing`` - work out the Morse "unit" (length of a dot) from the
                      run durations, so any sending speed works without
                      configuration.
4. ``runs_to_morse`` - classify ON runs as dot/dash and OFF runs as element,
                      letter or word gaps, then decode to text.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Sequence

import numpy as np

from . import morse


@dataclass
class Run:
    on: bool
    start: float
    duration: float


@dataclass
class Timing:
    unit: float  # seconds per Morse unit (one dot)
    dot_dash_split: float  # ON runs shorter than this are dots

    @property
    def wpm(self) -> float:
        # PARIS standard: 50 units per word -> unit = 1.2 / wpm
        return 1.2 / self.unit if self.unit > 0 else float("nan")


@dataclass
class DecodeResult:
    text: str
    morse: str
    timing: Timing | None
    threshold: float | None
    runs: list[Run] = field(default_factory=list)
    contrast: float = 0.0


class NoSignalError(RuntimeError):
    """Raised when no usable flashing is found in the signal."""


# --------------------------------------------------------------------------
# 1. Thresholding
# --------------------------------------------------------------------------

def otsu_threshold(values: np.ndarray, bins: int = 256) -> float:
    """Return the Otsu threshold separating ``values`` into two classes."""
    values = np.asarray(values, dtype=float)
    lo, hi = float(values.min()), float(values.max())
    if hi - lo < 1e-9:
        return lo
    hist, edges = np.histogram(values, bins=bins, range=(lo, hi))
    hist = hist.astype(float)
    centers = (edges[:-1] + edges[1:]) / 2
    w0 = np.cumsum(hist)
    w1 = w0[-1] - w0
    m0 = np.cumsum(hist * centers)
    mt = m0[-1]
    with np.errstate(divide="ignore", invalid="ignore"):
        mu0 = m0 / w0
        mu1 = (mt - m0) / w1
        between = w0 * w1 * (mu0 - mu1) ** 2
    between = np.nan_to_num(between)
    return float(edges[int(np.argmax(between)) + 1])


def binarize(
    values: Sequence[float],
    threshold: float | None = None,
    hysteresis: float = 0.15,
    min_contrast: float = 10.0,
) -> tuple[np.ndarray, float, float]:
    """Classify each brightness sample as ON (True) or OFF (False).

    Returns ``(states, threshold, contrast)`` where contrast is the
    difference between the mean ON and mean OFF brightness.
    """
    v = np.asarray(values, dtype=float)
    if v.size == 0:
        raise NoSignalError("no samples")
    if threshold is None:
        # Otsu leans toward the dominant (usually dark) class; refine to the
        # midpoint between the two class means (iterative ISODATA).
        thr = otsu_threshold(v)
        for _ in range(10):
            hi_v, lo_v = v[v > thr], v[v <= thr]
            if hi_v.size == 0 or lo_v.size == 0:
                break
            nxt = (hi_v.mean() + lo_v.mean()) / 2
            if abs(nxt - thr) < 1e-3:
                break
            thr = float(nxt)
    else:
        thr = float(threshold)
    on_vals, off_vals = v[v > thr], v[v <= thr]
    if on_vals.size == 0 or off_vals.size == 0:
        raise NoSignalError("brightness never crosses the threshold")
    contrast = float(on_vals.mean() - off_vals.mean())
    if threshold is None and contrast < min_contrast:
        raise NoSignalError(
            f"brightness contrast too low ({contrast:.1f} < {min_contrast}); "
            "no clear flashing detected"
        )
    band = hysteresis * contrast / 2
    rise, fall = thr + band, thr - band
    states = np.zeros(v.size, dtype=bool)
    state = bool(v[0] > thr)
    for i, x in enumerate(v):
        if state and x < fall:
            state = False
        elif not state and x > rise:
            state = True
        states[i] = state
    return states, thr, contrast


# --------------------------------------------------------------------------
# 2. Runs
# --------------------------------------------------------------------------

def to_runs(states: Sequence[bool], times: Sequence[float]) -> list[Run]:
    """Collapse per-sample states into runs.

    A run's duration is measured from the sample where it starts to the
    sample where the next run starts, which gives correct lengths for
    frame-based sampling. The final run extends one sample interval.
    """
    states = np.asarray(states, dtype=bool)
    times = np.asarray(times, dtype=float)
    if states.size == 0:
        return []
    change = np.flatnonzero(states[1:] != states[:-1]) + 1
    starts = np.concatenate(([0], change))
    ends = np.concatenate((change, [states.size]))
    dt = float(np.median(np.diff(times))) if times.size > 1 else 0.0
    runs = []
    for s, e in zip(starts, ends):
        t_end = times[e] if e < times.size else times[-1] + dt
        runs.append(Run(bool(states[s]), float(times[s]), float(t_end - times[s])))
    return runs


def merge_short_runs(runs: list[Run], min_duration: float) -> list[Run]:
    """Absorb glitch runs shorter than ``min_duration`` into their neighbours."""
    if min_duration <= 0 or not runs:
        return list(runs)
    out: list[Run] = []
    for r in runs:
        if out and r.duration < min_duration:
            out[-1] = Run(out[-1].on, out[-1].start, out[-1].duration + r.duration)
        elif out and out[-1].on == r.on:
            out[-1] = Run(r.on, out[-1].start, out[-1].duration + r.duration)
        else:
            out.append(Run(r.on, r.start, r.duration))
    # A short first run may survive; merge again for adjacent equal states.
    merged: list[Run] = []
    for r in out:
        if merged and merged[-1].on == r.on:
            merged[-1] = Run(r.on, merged[-1].start, merged[-1].duration + r.duration)
        else:
            merged.append(r)
    return merged


def trim_idle(runs: list[Run]) -> list[Run]:
    """Drop leading/trailing OFF runs (idle time before/after the message)."""
    i, j = 0, len(runs)
    while i < j and not runs[i].on:
        i += 1
    while j > i and not runs[j - 1].on:
        j -= 1
    return runs[i:j]


# --------------------------------------------------------------------------
# 3. Timing estimation
# --------------------------------------------------------------------------

def _two_means_log(durations: Sequence[float]) -> tuple[float, float, np.ndarray]:
    """1-D k-means (k=2) in log space. Returns (short, long, is_long mask)."""
    d = np.log(np.asarray(durations, dtype=float))
    lo, hi = d.min(), d.max()
    if hi - lo < 1e-9:
        c = float(np.exp(lo))
        return c, c, np.zeros(d.size, dtype=bool)
    c0, c1 = lo, hi
    for _ in range(50):
        mask = np.abs(d - c1) < np.abs(d - c0)
        n0, n1 = c0, c1
        if (~mask).any():
            n0 = d[~mask].mean()
        if mask.any():
            n1 = d[mask].mean()
        if abs(n0 - c0) < 1e-9 and abs(n1 - c1) < 1e-9:
            break
        c0, c1 = n0, n1
    return float(np.exp(c0)), float(np.exp(c1)), mask


def estimate_timing(runs: list[Run], wpm: float | None = None) -> Timing:
    """Estimate the Morse unit length from the observed run durations."""
    if wpm:
        unit = 1.2 / wpm
        return Timing(unit=unit, dot_dash_split=2 * unit)

    on = [r.duration for r in runs if r.on]
    off = [r.duration for r in runs if not r.on]
    if not on:
        raise NoSignalError("no flashes found")

    short, long, is_long = _two_means_log(on)
    if long / short >= 2.0:
        # Both dots and dashes are present.
        on_arr = np.asarray(on)
        dots, dashes = on_arr[~is_long], on_arr[is_long]
        unit = float((dots.sum() + dashes.sum() / 3) / on_arr.size)
        return Timing(unit=unit, dot_dash_split=math.sqrt(short * long))

    # Only one kind of element. Use the shortest gaps (element spacing,
    # nominally 1 unit) to decide whether they are dots or dashes.
    elem = float(np.median(on))
    if off:
        gap_short, _, _ = _two_means_log(off)
        if elem / gap_short >= 2.0:
            unit = elem / 3  # all dashes
        else:
            unit = elem  # all dots
    else:
        unit = elem  # single flash: assume a dot ("E")
    return Timing(unit=unit, dot_dash_split=2 * unit)


# --------------------------------------------------------------------------
# 4. Classification
# --------------------------------------------------------------------------

def runs_to_morse(
    runs: list[Run],
    timing: Timing,
    letter_gap: float = 2.0,
    word_gap: float = 5.0,
) -> str:
    """Convert runs to a Morse string ('.', '-', ' ' letters, ' / ' words).

    ``letter_gap`` / ``word_gap`` are thresholds in units. Standard Morse
    uses 1 unit between elements, 3 between letters and 7 between words.
    """
    parts: list[str] = []
    for r in trim_idle(runs):
        if r.on:
            parts.append("-" if r.duration >= timing.dot_dash_split else ".")
        else:
            units = r.duration / timing.unit
            if units >= word_gap:
                parts.append(" / ")
            elif units >= letter_gap:
                parts.append(" ")
    return "".join(parts)


def decode_signal(
    times: Sequence[float],
    values: Sequence[float],
    *,
    threshold: float | None = None,
    hysteresis: float = 0.15,
    min_contrast: float = 10.0,
    min_run: float = 0.0,
    wpm: float | None = None,
    letter_gap: float = 2.0,
    word_gap: float = 5.0,
) -> DecodeResult:
    """Full pipeline: brightness samples -> decoded text."""
    states, thr, contrast = binarize(values, threshold, hysteresis, min_contrast)
    runs = merge_short_runs(to_runs(states, times), min_run)
    active = trim_idle(runs)
    if not active:
        raise NoSignalError("no flashes found")
    timing = estimate_timing(active, wpm)
    code = runs_to_morse(active, timing, letter_gap, word_gap)
    return DecodeResult(
        text=morse.decode(code),
        morse=code,
        timing=timing,
        threshold=thr,
        runs=runs,
        contrast=contrast,
    )
