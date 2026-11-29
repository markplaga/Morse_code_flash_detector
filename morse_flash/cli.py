"""Command-line interface: ``morse-flash decode`` / ``morse-flash synth``."""

from __future__ import annotations

import argparse
import csv
import sys
import time

from . import decoder, morse


def _add_decode_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("source", help="video file path, or camera index (e.g. 0) for live")
    p.add_argument("--mode", choices=["auto", "peak", "roi"], default=None,
                   help="where to look for the light: auto (most-changing region, "
                        "default), peak (brightest pixels anywhere), roi (--roi box)")
    p.add_argument("--roi", help="region x,y,w,h in pixels (implies --mode roi)")
    p.add_argument("--wpm", type=float,
                   help="force sending speed in words/minute (default: auto-detect)")
    p.add_argument("--threshold", type=float,
                   help="fixed ON/OFF brightness threshold 0-255 (default: auto)")
    p.add_argument("--min-contrast", type=float, default=10.0,
                   help="minimum ON-OFF brightness difference to accept (default 10)")
    p.add_argument("--hysteresis", type=float, default=0.15,
                   help="hysteresis band as fraction of contrast (default 0.15)")
    p.add_argument("--min-run", type=float, default=0.0,
                   help="ignore flashes/gaps shorter than this many seconds")
    p.add_argument("--letter-gap", type=float, default=2.0,
                   help="gap (in units) that separates letters (default 2)")
    p.add_argument("--word-gap", type=float, default=5.0,
                   help="gap (in units) that separates words (default 5)")
    p.add_argument("--width", type=int, default=480,
                   help="analysis width in pixels; frames are downscaled (default 480)")
    p.add_argument("--fraction", type=float, default=0.1,
                   help="measure the mean of this brightest fraction of region pixels")
    p.add_argument("--max-seconds", type=float, help="only process this much video")
    p.add_argument("--calibrate", type=float, default=3.0,
                   help="live/stream auto mode: seconds used to locate the light")
    p.add_argument("--live", action="store_true",
                   help="decode while reading and print text as it arrives "
                        "(always on for cameras)")
    p.add_argument("--csv", help="write the brightness signal (time,brightness,on) to CSV")
    p.add_argument("-v", "--verbose", action="store_true",
                   help="show Morse symbols, timing and detection details")


def _decode_kwargs(a: argparse.Namespace) -> dict:
    return dict(threshold=a.threshold, hysteresis=a.hysteresis,
                min_contrast=a.min_contrast, min_run=a.min_run, wpm=a.wpm,
                letter_gap=a.letter_gap, word_gap=a.word_gap)


def _report(res: decoder.DecodeResult, verbose: bool) -> None:
    if verbose:
        t = res.timing
        print(f"threshold : {res.threshold:.1f}  (contrast {res.contrast:.1f})", file=sys.stderr)
        if t:
            print(f"unit      : {t.unit * 1000:.0f} ms  (~{t.wpm:.1f} WPM)", file=sys.stderr)
        print(f"flashes   : {sum(r.on for r in res.runs)}", file=sys.stderr)
        print(f"morse     : {res.morse}", file=sys.stderr)
    print(res.text)


def _write_csv(path: str, times, values, threshold) -> None:
    with open(path, "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["time_s", "brightness", "on"])
        for t, v in zip(times, values):
            w.writerow([f"{t:.4f}", f"{v:.2f}", int(threshold is not None and v > threshold)])


def cmd_decode(a: argparse.Namespace) -> int:
    from . import video  # imported lazily so the decoder works without OpenCV

    roi = video.parse_roi(a.roi) if a.roi else None
    mode = a.mode or ("roi" if roi else "auto")
    live = a.live or a.source.isdigit()

    def show_region(region):
        if a.verbose:
            print(f"region    : {region if region else 'whole frame'} (x,y,w,h)",
                  file=sys.stderr)

    if not live:
        sig = video.extract_signal(a.source, mode, roi, a.width, a.fraction, a.max_seconds)
        if a.verbose:
            print(f"frames    : {len(sig.times)} @ {sig.fps:.1f} fps", file=sys.stderr)
            show_region(sig.region)
        try:
            res = decoder.decode_signal(sig.times, sig.values, **_decode_kwargs(a))
        except decoder.NoSignalError as e:
            if a.csv:
                _write_csv(a.csv, sig.times, sig.values, None)
            print(f"error: {e}", file=sys.stderr)
            return 2
        if a.csv:
            _write_csv(a.csv, sig.times, sig.values, res.threshold)
        _report(res, a.verbose)
        return 0

    # Live / streaming: re-decode periodically and update the line in place.
    times, values = [], []
    last_text, last_update = None, 0.0
    res = None
    print("Listening for flashes... (Ctrl+C to stop)", file=sys.stderr)
    try:
        for t, v in video.stream_signal(a.source, mode, roi, a.width, a.fraction,
                                        a.calibrate, a.max_seconds, show_region):
            times.append(t)
            values.append(v)
            now = time.monotonic()
            if now - last_update < 0.25 or len(times) < 3:
                continue
            last_update = now
            try:
                res = decoder.decode_signal(times, values, **_decode_kwargs(a))
            except decoder.NoSignalError:
                continue
            if res.text != last_text:
                last_text = res.text
                sys.stderr.write(f"\r\033[K{res.text}  [{res.morse[-40:]}]")
                sys.stderr.flush()
    except KeyboardInterrupt:
        pass
    sys.stderr.write("\n")
    try:
        res = decoder.decode_signal(times, values, **_decode_kwargs(a))
    except decoder.NoSignalError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    finally:
        if a.csv and times:
            _write_csv(a.csv, times, values, res.threshold if res else None)
    _report(res, a.verbose)
    return 0


def cmd_synth(a: argparse.Namespace) -> int:
    from . import synth

    synth.make_video(a.text, a.output, wpm=a.wpm, fps=a.fps, noise=a.noise,
                     distractor=not a.no_distractor, seed=a.seed)
    print(f"wrote {a.output}  ({morse.encode(a.text)})")
    return 0


def cmd_text(a: argparse.Namespace) -> int:
    print(morse.decode(a.code) if a.decode else morse.encode(a.code))
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="morse-flash",
        description="Detect bright flashes of light in video and decode the Morse code they send.")
    sub = p.add_subparsers(dest="command", required=True)

    d = sub.add_parser("decode", help="decode Morse from a video file or camera")
    _add_decode_args(d)
    d.set_defaults(func=cmd_decode)

    s = sub.add_parser("synth", help="generate a test video of a light flashing Morse")
    s.add_argument("text")
    s.add_argument("output", help="output .mp4 path")
    s.add_argument("--wpm", type=float, default=15.0)
    s.add_argument("--fps", type=float, default=30.0)
    s.add_argument("--noise", type=float, default=6.0)
    s.add_argument("--no-distractor", action="store_true",
                   help="omit the steady bright lamp")
    s.add_argument("--seed", type=int, default=0)
    s.set_defaults(func=cmd_synth)

    t = sub.add_parser("text", help="encode text to Morse, or decode with --decode")
    t.add_argument("code")
    t.add_argument("--decode", action="store_true")
    t.set_defaults(func=cmd_text)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return args.func(args)
    except (IOError, ValueError, RuntimeError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
