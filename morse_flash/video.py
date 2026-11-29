"""Extract a brightness-over-time signal from a video file or camera.

Three ways of choosing where to measure brightness:

* ``auto`` - find the region whose brightness *changes* the most over time
  (the blinking light), ignoring steady bright things like lamps or sky.
* ``peak`` - use the brightest pixels anywhere in the frame. Works when the
  camera moves or the light is the brightest object in view.
* ``roi``  - a user-supplied rectangle ``x,y,w,h`` (in original pixels).
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Callable, Iterator

import cv2
import numpy as np


@dataclass
class Region:
    x: int
    y: int
    w: int
    h: int

    def scaled(self, s: float) -> "Region":
        return Region(int(self.x * s), int(self.y * s),
                      max(1, int(round(self.w * s))), max(1, int(round(self.h * s))))

    def __str__(self) -> str:
        return f"{self.x},{self.y},{self.w},{self.h}"


def parse_roi(text: str) -> Region:
    parts = [int(p) for p in text.replace(" ", "").split(",")]
    if len(parts) != 4 or parts[2] <= 0 or parts[3] <= 0:
        raise ValueError("ROI must be x,y,w,h with positive width and height")
    return Region(*parts)


def open_source(source: str) -> tuple[cv2.VideoCapture, bool]:
    """Open a file path or camera index. Returns (capture, is_live)."""
    is_live = source.isdigit()
    cap = cv2.VideoCapture(int(source) if is_live else source)
    if not cap.isOpened():
        raise IOError(f"could not open video source {source!r}")
    return cap, is_live


def _prepare(frame: np.ndarray, width: int) -> tuple[np.ndarray, float]:
    """Grayscale + downscale to ``width`` pixels wide. Returns (gray, scale)."""
    gray = frame if frame.ndim == 2 else cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape
    scale = min(1.0, width / w)
    if scale < 1.0:
        gray = cv2.resize(gray, (int(w * scale), int(h * scale)),
                          interpolation=cv2.INTER_AREA)
    return gray, scale


def top_mean(pixels: np.ndarray, fraction: float = 0.1) -> float:
    """Mean of the brightest ``fraction`` of pixels (robust to small lights)."""
    flat = pixels.ravel()
    k = max(1, int(flat.size * fraction))
    if k >= flat.size:
        return float(flat.mean())
    return float(np.partition(flat, flat.size - k)[-k:].mean())


class VarianceLocator:
    """Accumulates per-pixel temporal variance to find the blinking light."""

    def __init__(self) -> None:
        self.n = 0
        self.s: np.ndarray | None = None
        self.ss: np.ndarray | None = None

    def add(self, gray: np.ndarray) -> None:
        f = gray.astype(np.float64)
        if self.s is None:
            self.s = np.zeros_like(f)
            self.ss = np.zeros_like(f)
        self.s += f
        self.ss += f * f
        self.n += 1

    def locate(self, pad: float = 0.5) -> Region:
        """Return the bounding box (analysis pixels) of the most-varying blob."""
        if self.n < 2 or self.s is None:
            raise RuntimeError("not enough frames to locate the light")
        mean = self.s / self.n
        std = np.sqrt(np.maximum(self.ss / self.n - mean * mean, 0))
        std = cv2.GaussianBlur(std.astype(np.float32), (5, 5), 0)
        peak = float(std.max())
        if peak <= 0:
            raise RuntimeError("nothing in the video changes brightness")
        py, px = np.unravel_index(int(np.argmax(std)), std.shape)
        mask = (std >= 0.5 * peak).astype(np.uint8)
        n, labels, stats, _c = cv2.connectedComponentsWithStats(mask)
        lab = labels[py, px]
        x, y, w, h = (int(v) for v in stats[lab, :4])
        # Pad so the whole light (incl. glow) is inside the box.
        px_pad, py_pad = int(w * pad) + 2, int(h * pad) + 2
        H, W = std.shape
        x0, y0 = max(0, x - px_pad), max(0, y - py_pad)
        x1, y1 = min(W, x + w + px_pad), min(H, y + h + py_pad)
        return Region(x0, y0, x1 - x0, y1 - y0)


def measure(gray: np.ndarray, region: Region | None, fraction: float) -> float:
    if region is not None:
        gray = gray[region.y:region.y + region.h, region.x:region.x + region.w]
    return top_mean(gray, fraction)


@dataclass
class Signal:
    times: np.ndarray
    values: np.ndarray
    fps: float
    region: Region | None  # in original-resolution pixels


def _frames(cap: cv2.VideoCapture, width: int, live: bool,
            max_seconds: float | None) -> Iterator[tuple[float, np.ndarray, float]]:
    """Yield (timestamp, gray_small, scale) for each frame."""
    fps = cap.get(cv2.CAP_PROP_FPS) or 0.0
    if not live and fps <= 0:
        fps = 30.0
    t0 = time.monotonic()
    i = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            return
        t = (time.monotonic() - t0) if live else i / fps
        if max_seconds is not None and t > max_seconds:
            return
        gray, scale = _prepare(frame, width)
        yield t, gray, scale
        i += 1


def extract_signal(
    source: str,
    mode: str = "auto",
    roi: Region | None = None,
    width: int = 480,
    fraction: float = 0.1,
    max_seconds: float | None = None,
) -> Signal:
    """Read a whole video file and return its brightness signal."""
    cap, live = open_source(source)
    if live:
        cap.release()
        raise ValueError("use stream_signal() for live cameras")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    region_small: Region | None = None
    region_full: Region | None = None
    scale = 1.0

    if mode == "auto":
        loc = VarianceLocator()
        for _t, gray, scale in _frames(cap, width, False, max_seconds):
            loc.add(gray)
        region_small = loc.locate()
        region_full = region_small.scaled(1 / scale)
        cap.release()
        cap, _ = open_source(source)
    elif mode == "roi":
        if roi is None:
            raise ValueError("mode 'roi' needs a region")
        region_full = roi

    times, values = [], []
    for t, gray, scale in _frames(cap, width, False, max_seconds):
        if mode == "roi" and region_small is None:
            region_small = roi.scaled(scale)
        times.append(t)
        values.append(measure(gray, region_small, fraction))
    cap.release()
    if not times:
        raise IOError("video contains no frames")
    return Signal(np.asarray(times), np.asarray(values), fps, region_full)


def stream_signal(
    source: str,
    mode: str = "auto",
    roi: Region | None = None,
    width: int = 480,
    fraction: float = 0.1,
    calibrate: float = 3.0,
    max_seconds: float | None = None,
    on_region: Callable[[Region | None], None] | None = None,
) -> Iterator[tuple[float, float]]:
    """Yield (timestamp, brightness) samples from a camera or file as read.

    In ``auto`` mode the first ``calibrate`` seconds are buffered to locate
    the blinking light, then replayed so no samples are lost.
    """
    cap, live = open_source(source)
    try:
        frames = _frames(cap, width, live, max_seconds)
        region_small: Region | None = None
        if mode == "auto":
            loc = VarianceLocator()
            buffered = []
            for t, gray, scale in frames:
                loc.add(gray)
                buffered.append((t, gray))
                if t >= calibrate:
                    break
            region_small = loc.locate()
            if on_region:
                on_region(region_small.scaled(1 / scale))
            for t, gray in buffered:
                yield t, measure(gray, region_small, fraction)
        elif mode == "roi":
            if roi is None:
                raise ValueError("mode 'roi' needs a region")
            if on_region:
                on_region(roi)
        for t, gray, scale in frames:
            if mode == "roi" and region_small is None:
                region_small = roi.scaled(scale)
            yield t, measure(gray, region_small, fraction)
    finally:
        cap.release()
