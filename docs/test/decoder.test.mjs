// Run with: node --test web/test
import test from "node:test";
import assert from "node:assert/strict";
import { encode, decodeMorse, FlashDetector } from "../decoder.js";

function schedule(text, wpm) {
  const unit = 1.2 / wpm, on = [];
  let t = 1;
  const words = encode(text).split(" / ");
  words.forEach((word, wi) => {
    const letters = word.split(" ");
    letters.forEach((letter, li) => {
      [...letter].forEach((el, ei) => {
        const d = el === "." ? unit : 3 * unit;
        on.push([t, t + d]); t += d;
        if (ei < letter.length - 1) t += unit;
      });
      if (li < letters.length - 1) t += 3 * unit;
    });
    if (wi < words.length - 1) t += 7 * unit;
  });
  return { on, end: t + 1.5 };
}

function simulate(text, { wpm = 15, fps = 30, noise = 5, jitter = 0, seed = 1 } = {}) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const { on, end } = schedule(text, wpm);
  const det = new FlashDetector();
  for (let i = 0; i * (1 / fps) < end; i++) {
    const t0 = i / fps, t1 = (i + 1) / fps;
    let lit = 0;
    for (const [a, b] of on) lit += Math.max(0, Math.min(t1, b) - Math.max(t0, a));
    lit *= fps;
    const v = 60 + 150 * lit + (rnd() - 0.5) * 2 * noise;
    det.push(t0 + (rnd() - 0.5) * jitter, v);
  }
  return det.decode().text.trim();
}

test("encode/decode roundtrip", () => {
  assert.equal(decodeMorse(encode("Hello World 73")), "HELLO WORLD 73");
});

for (const wpm of [5, 10, 15, 20]) {
  test(`decodes at ${wpm} wpm`, () => {
    assert.equal(simulate("SOS HELP NEEDED", { wpm }), "SOS HELP NEEDED");
  });
}

test("tolerates timestamp jitter", () => {
  assert.equal(simulate("THE QUICK BROWN FOX", { wpm: 12, jitter: 0.012 }), "THE QUICK BROWN FOX");
});

test("all dots / all dashes", () => {
  assert.equal(simulate("EISH 5", { wpm: 12 }), "EISH 5");
  assert.equal(simulate("TMO 0", { wpm: 12 }), "TMO 0");
});

test("no signal yields nothing", () => {
  const det = new FlashDetector();
  for (let i = 0; i < 300; i++) det.push(i / 30, 100 + Math.sin(i) * 2);
  assert.equal(det.decode().text, "");
});
