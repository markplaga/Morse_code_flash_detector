"""Generate synthetic test videos of a light flashing Morse code."""

from __future__ import annotations

import cv2
import numpy as np

from . import morse


def schedule(text: str, wpm: float = 15.0, lead: float = 1.0,
             tail: float = 1.0) -> list[tuple[float, float]]:
    """Return a list of (start, end) times in seconds when the light is ON."""
    unit = 1.2 / wpm
    t = lead
    on: list[tuple[float, float]] = []
    words = morse.encode(text).split(" / ")
    for wi, word in enumerate(words):
        for li, letter in enumerate(word.split()):
            for ei, el in enumerate(letter):
                dur = unit if el == "." else 3 * unit
                on.append((t, t + dur))
                t += dur
                if ei < len(letter) - 1:
                    t += unit
            if li < len(word.split()) - 1:
                t += 3 * unit
        if wi < len(words) - 1:
            t += 7 * unit
    return on + [(t + tail, t + tail)]  # sentinel marks total length


def make_video(
    text: str,
    path: str,
    wpm: float = 15.0,
    fps: float = 30.0,
    size: tuple[int, int] = (640, 360),
    light_pos: tuple[int, int] | None = None,
    noise: float = 6.0,
    distractor: bool = True,
    seed: int = 0,
) -> None:
    """Write a video with a flashing light (plus a steady lamp and noise)."""
    rng = np.random.default_rng(seed)
    w, h = size
    sched = schedule(text, wpm)
    total = sched[-1][1]
    pulses = sched[:-1]
    lx, ly = light_pos or (int(w * 0.7), int(h * 0.4))
    writer = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
    if not writer.isOpened():
        raise IOError(f"cannot write {path}")
    yy, xx = np.mgrid[0:h, 0:w]
    background = (40 + 30 * yy / h).astype(np.float32)
    if distractor:  # a steady bright lamp that must be ignored
        background += 200 * np.exp(-(((xx - w * 0.2) ** 2 + (yy - h * 0.6) ** 2) / (2 * 12 ** 2)))
    glow = np.exp(-(((xx - lx) ** 2 + (yy - ly) ** 2) / (2 * 6 ** 2))).astype(np.float32)
    n = int(total * fps) + 1
    for i in range(n):
        t0, t1 = i / fps, (i + 1) / fps
        # Fraction of this frame's exposure during which the light is on.
        lit = sum(max(0.0, min(t1, e) - max(t0, s)) for s, e in pulses) * fps
        img = background + 210 * lit * glow + rng.normal(0, noise, (h, w))
        img = np.clip(img, 0, 255).astype(np.uint8)
        writer.write(cv2.cvtColor(img, cv2.COLOR_GRAY2BGR))
    writer.release()
