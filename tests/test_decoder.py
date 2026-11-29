import numpy as np
import pytest
from morse_flash import decoder, morse
from morse_flash.synth import schedule


def simulate(text, wpm=15, fps=30, noise=5, seed=0):
    rng = np.random.default_rng(seed)
    sched = schedule(text, wpm)
    pulses, total = sched[:-1], sched[-1][1]
    times, values = [], []
    for i in range(int(total * fps)):
        t0, t1 = i / fps, (i + 1) / fps
        lit = sum(max(0, min(t1, e) - max(t0, s)) for s, e in pulses) * fps
        times.append(t0)
        values.append(60 + 150 * lit + rng.normal(0, noise))
    return decoder.decode_signal(times, values).text


def test_roundtrip():
    assert morse.decode(morse.encode("Hello World")) == "HELLO WORLD"


@pytest.mark.parametrize("wpm", [5, 10, 15, 20])
def test_decode_speeds(wpm):
    assert simulate("SOS HELP", wpm=wpm) == "SOS HELP"


def test_video_roundtrip(tmp_path):
    from morse_flash import synth, video
    path = str(tmp_path / "t.mp4")
    synth.make_video("CQ DX", path, wpm=12)
    sig = video.extract_signal(path)
    assert decoder.decode_signal(sig.times, sig.values).text == "CQ DX"
