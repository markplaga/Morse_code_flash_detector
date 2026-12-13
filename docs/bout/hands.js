// Hand tracking with MediaPipe Hand Landmarker (runs on-device; no video leaves the browser).
// Each hand is one controller handle:
//   - moving the hands moves the handles (side to side = lean left/right,
//     toward/away from the camera (or up/down) = lean forward/back)
//   - the thumb is the plunger: thumb pointing UP = arm at rest,
//     thumb swung down to HORIZONTAL = throw that fist.
const MP = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
const MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class HandInput {
  constructor() {
    this.ready = false; this.video = null; this.lm = null; this.lastT = -1;
    this.threshold = 55;          // degrees from straight up that counts as "pressed"
    this.depthMode = "depth";     // "depth" (toward camera) or "height" (raise hands)
    this.sens = 1;
    this.neutral = null;          // calibrated rest pose {L:{x,y,s}, R:{x,y,s}}
    this.bothSince = 0;
    this.out = { ok: false, lx: 0, lz: 0, pl: false, pr: false, angL: 0, angR: 0, seenL: false, seenR: false };
    this.hands = { L: null, R: null };
  }

  async start(video) {
    this.video = video;
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" }, audio: false,
    });
    video.srcObject = stream;
    await video.play();
    const vision = await import(MP + "/vision_bundle.mjs");
    const fileset = await vision.FilesetResolver.forVisionTasks(MP + "/wasm");
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: MODEL, delegate },
      runningMode: "VIDEO", numHands: 2,
      minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    });
    try { this.lm = await vision.HandLandmarker.createFromOptions(fileset, opts("GPU")); }
    catch { this.lm = await vision.HandLandmarker.createFromOptions(fileset, opts("CPU")); }
    this.ready = true;
  }

  calibrate() { this.neutral = null; this.bothSince = 0; }

  update(now) {
    const o = this.out;
    if (!this.ready || this.video.readyState < 2) return o;
    if (this.video.currentTime === this.lastT) return o;
    this.lastT = this.video.currentTime;
    const res = this.lm.detectForVideo(this.video, now);
    const W = this.video.videoWidth, H = this.video.videoHeight;
    const found = (res.landmarks || []).map((p) => {
      const x = 1 - p[9].x, y = p[9].y;                      // palm centre, mirrored like a selfie
      const s = Math.hypot((p[9].x - p[0].x) * W, (p[9].y - p[0].y) * H) / H; // palm size: closer = bigger
      const dx = (p[4].x - p[2].x) * W, dy = (p[4].y - p[2].y) * H;
      const ang = Math.atan2(Math.abs(dx), -dy) * 180 / Math.PI; // 0 = thumb up, 90 = horizontal
      return { x, y, s, ang, pts: p };
    });
    found.sort((a, b) => a.x - b.x);
    let L = null, R = null;
    if (found.length >= 2) { L = found[0]; R = found[found.length - 1]; }
    else if (found.length === 1) { if (found[0].x < 0.5) L = found[0]; else R = found[0]; }

    const sm = (prev, cur) => {
      if (!cur) return null;
      if (!prev) return { ...cur };
      const k = 0.45;
      return { ...cur, x: prev.x + (cur.x - prev.x) * k, y: prev.y + (cur.y - prev.y) * k, s: prev.s + (cur.s - prev.s) * k, ang: prev.ang + (cur.ang - prev.ang) * 0.7 };
    };
    this.hands.L = sm(this.hands.L, L);
    this.hands.R = sm(this.hands.R, R);
    const hL = this.hands.L, hR = this.hands.R;

    // auto-calibrate the rest pose once both hands have been held up for a moment
    if (!this.neutral) {
      if (hL && hR) {
        if (!this.bothSince) this.bothSince = now;
        if (now - this.bothSince > 700) this.neutral = { L: { x: hL.x, y: hL.y, s: hL.s }, R: { x: hR.x, y: hR.y, s: hR.s } };
      } else this.bothSince = 0;
    }

    const T = this.threshold;
    const press = (h, was) => (h ? (was ? h.ang > T - 15 : h.ang > T) : false);
    o.pl = press(hL, o.pl); o.pr = press(hR, o.pr);
    o.angL = hL ? hL.ang : 0; o.angR = hR ? hR.ang : 0;
    o.seenL = !!hL; o.seenR = !!hR;

    if (this.neutral && (hL || hR)) {
      let dx = 0, dz = 0, n = 0;
      for (const [h, nn] of [[hL, this.neutral.L], [hR, this.neutral.R]]) {
        if (!h) continue;
        dx += h.x - nn.x;
        dz += this.depthMode === "depth" ? (h.s / nn.s - 1) * 0.55 : (nn.y - h.y);
        n++;
      }
      o.lx = clamp((dx / n) * 4.5 * this.sens, -1, 1);
      o.lz = clamp((dz / n) * 4.5 * this.sens, -1, 1);
      o.ok = true;
    } else { o.lx *= 0.9; o.lz *= 0.9; o.ok = false; }
    return o;
  }

  draw(ctx) {
    const c = ctx.canvas, W = c.width, H = c.height;
    ctx.save();
    ctx.translate(W, 0); ctx.scale(-1, 1);
    if (this.video && this.video.readyState >= 2) ctx.drawImage(this.video, 0, 0, W, H);
    ctx.restore();
    ctx.fillStyle = "rgba(10,14,24,0.35)"; ctx.fillRect(0, 0, W, H);
    const bones = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 9], [9, 13], [13, 17], [0, 17], [5, 6], [6, 7], [7, 8], [9, 10], [10, 11], [11, 12], [13, 14], [14, 15], [15, 16], [17, 18], [18, 19], [19, 20]];
    for (const [side, h] of [["L", this.hands.L], ["R", this.hands.R]]) {
      if (!h) continue;
      const pressed = side === "L" ? this.out.pl : this.out.pr;
      const P = (i) => [(1 - h.pts[i].x) * W, h.pts[i].y * H];
      ctx.strokeStyle = "rgba(255,255,255,0.55)"; ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (const [a, b] of bones) { const pa = P(a), pb = P(b); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); }
      ctx.stroke();
      const [tx, ty] = P(4), [bx, by] = P(2);
      ctx.strokeStyle = pressed ? "#ff6b3d" : "#7fe3d6"; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(tx, ty); ctx.stroke();
      ctx.fillStyle = pressed ? "#ff6b3d" : "#7fe3d6";
      ctx.font = "bold 12px system-ui"; ctx.textAlign = "center";
      ctx.fillText(side + " " + Math.round(h.ang) + "°", P(0)[0], P(0)[1] + 16);
    }
    if (!this.neutral) {
      ctx.fillStyle = "#fff"; ctx.font = "bold 12px system-ui"; ctx.textAlign = "center";
      ctx.fillText("Hold both fists up, thumbs up…", W / 2, H - 10);
    }
  }
}
