// Piston Bout: an original tabletop robot-boxing game in 3D.
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { HandInput } from "./hands.js";
import { Link, newRoomCode } from "./net.js";

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;

// ---------------------------------------------------------------- renderer & scene
const canvas = $("scene");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x10131c);
scene.fog = new THREE.Fog(0x10131c, 7, 16);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.55;

const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 50);

scene.add(new THREE.HemisphereLight(0x9fb4d8, 0x1a1410, 0.35));
const key = new THREE.SpotLight(0xfff1dc, 60, 12, Math.PI / 5, 0.45, 1.6);
key.position.set(0.6, 5.2, 1.2); key.target.position.set(0, 0.6, 0);
key.castShadow = true; key.shadow.mapSize.set(2048, 2048); key.shadow.bias = -0.0004; key.shadow.radius = 4;
scene.add(key, key.target);
const rimA = new THREE.PointLight(0xff9a5a, 6, 6); rimA.position.set(-2.2, 1.8, 1.8); scene.add(rimA);
const rimB = new THREE.PointLight(0x5ad8ff, 6, 6); rimB.position.set(2.2, 1.8, -1.8); scene.add(rimB);

// ---------------------------------------------------------------- materials
const M = (color, metalness, roughness, extra = {}) => new THREE.MeshStandardMaterial({ color, metalness, roughness, ...extra });
const mat = {
  copper: M(0xb86b35, 0.85, 0.32), copperDark: M(0x6e3a1a, 0.8, 0.45), brass: M(0xc9a24a, 0.9, 0.28),
  cream: M(0xefe2c4, 0.1, 0.5), teal: M(0x23988a, 0.35, 0.35), tealDark: M(0x135a52, 0.4, 0.45),
  steel: M(0x9aa3ad, 0.9, 0.3), black: M(0x15161a, 0.3, 0.6), rubber: M(0x1d1d20, 0.0, 0.85),
  orange: M(0xe0632b, 0.2, 0.4), wood: M(0x5a3720, 0.05, 0.62), glassWarm: M(0xffb347, 0, 0.2, { emissive: 0xff7a1a, emissiveIntensity: 1.6 }),
  glassCyan: M(0x9ff2ff, 0, 0.2, { emissive: 0x31d6ff, emissiveIntensity: 1.8 }),
};

function mesh(geo, m, cast = true) { const o = new THREE.Mesh(geo, m); o.castShadow = cast; o.receiveShadow = true; return o; }

// ---------------------------------------------------------------- arena
function matTexture() {
  const c = document.createElement("canvas"); c.width = c.height = 1024;
  const g = c.getContext("2d");
  const grd = g.createRadialGradient(512, 512, 50, 512, 512, 720);
  grd.addColorStop(0, "#26355a"); grd.addColorStop(1, "#141c33");
  g.fillStyle = grd; g.fillRect(0, 0, 1024, 1024);
  g.strokeStyle = "rgba(243,230,200,.85)"; g.lineWidth = 14; g.strokeRect(40, 40, 944, 944);
  g.lineWidth = 4; g.strokeRect(70, 70, 884, 884);
  g.beginPath(); g.arc(512, 512, 170, 0, Math.PI * 2); g.stroke();
  // cog in the middle
  g.save(); g.translate(512, 512); g.fillStyle = "rgba(243,230,200,.14)";
  for (let i = 0; i < 12; i++) { g.rotate(Math.PI / 6); g.fillRect(-18, -150, 36, 40); }
  g.beginPath(); g.arc(0, 0, 118, 0, Math.PI * 2); g.fill(); g.restore();
  g.fillStyle = "rgba(243,230,200,.9)"; g.font = "900 64px system-ui"; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText("PISTON", 512, 480); g.fillText("BOUT", 512, 548);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}

const arena = new THREE.Group(); scene.add(arena);
const RING = 1.3; // half-size of the ring
{
  const table = mesh(new THREE.BoxGeometry(9, 0.25, 7), mat.wood, false); table.position.y = -0.55; arena.add(table);
  const plinth = mesh(new THREE.BoxGeometry(RING * 2 + 0.5, 0.42, RING * 2 + 0.5), mat.cream); plinth.position.y = -0.22; arena.add(plinth);
  const stripe = mesh(new THREE.BoxGeometry(RING * 2 + 0.52, 0.06, RING * 2 + 0.52), mat.copper); stripe.position.y = -0.2; arena.add(stripe);
  const floor = mesh(new THREE.BoxGeometry(RING * 2, 0.04, RING * 2), new THREE.MeshStandardMaterial({ map: matTexture(), roughness: 0.85 }), false);
  floor.position.y = -0.02; arena.add(floor);
  const postGeo = new THREE.CylinderGeometry(0.045, 0.055, 0.95, 20);
  const capGeo = new THREE.SphereGeometry(0.07, 20, 14);
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const [x, z] of corners) {
    const p = mesh(postGeo, mat.brass); p.position.set(x * RING, 0.47, z * RING); arena.add(p);
    const c = mesh(capGeo, x * z > 0 ? mat.orange : mat.teal); c.position.set(x * RING, 0.97, z * RING); arena.add(c);
  }
  const ropeMats = [mat.cream, mat.copper, mat.cream];
  [0.35, 0.6, 0.85].forEach((y, i) => {
    for (let k = 0; k < 4; k++) {
      const [x1, z1] = corners[k], [x2, z2] = corners[(k + 1) % 4];
      const len = Math.hypot(x2 - x1, z2 - z1) * RING;
      const r = mesh(new THREE.CylinderGeometry(0.014, 0.014, len, 10), ropeMats[i]);
      r.position.set((x1 + x2) / 2 * RING, y, (z1 + z2) / 2 * RING);
      r.rotation.z = Math.PI / 2; r.rotation.y = Math.atan2(-(z2 - z1), x2 - x1);
      arena.add(r);
    }
  });
}

// ---------------------------------------------------------------- robots (original designs)
function coilGeometry(turns = 7, radius = 0.07, height = 1) {
  const pts = [];
  for (let i = 0; i <= turns * 24; i++) { const a = i / 24 * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a) * radius, i / (turns * 24) * height, Math.sin(a) * radius)); }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), turns * 48, 0.011, 8, false);
}

function buildRobot(style) {
  const A = style === "rivet"
    ? { body: mat.copper, trim: mat.brass, dark: mat.copperDark, glove: mat.cream, eye: mat.glassWarm }
    : { body: mat.teal, trim: mat.cream, dark: mat.tealDark, glove: mat.orange, eye: mat.glassCyan };
  const root = new THREE.Group();           // placed in the ring, faces local -z
  const base = mesh(new THREE.CylinderGeometry(0.26, 0.3, 0.06, 32), mat.steel); base.position.y = 0.03; root.add(base);
  const lean = new THREE.Group(); lean.position.y = 0.06; root.add(lean); // pivots at the feet

  // legs
  for (const s of [-1, 1]) {
    const leg = mesh(new THREE.CylinderGeometry(0.06, 0.075, 0.42, 16), A.dark); leg.position.set(s * 0.1, 0.25, 0); lean.add(leg);
    const knee = mesh(new THREE.SphereGeometry(0.075, 16, 12), A.trim); knee.position.set(s * 0.1, 0.26, -0.01); lean.add(knee);
    const foot = mesh(new THREE.BoxGeometry(0.13, 0.06, 0.2), A.dark); foot.position.set(s * 0.1, 0.03, -0.03); lean.add(foot);
  }
  const hips = mesh(new THREE.CylinderGeometry(0.16, 0.14, 0.1, 24), A.trim); hips.position.y = 0.5; lean.add(hips);

  const torso = new THREE.Group(); torso.position.y = 0.78; lean.add(torso);
  let gaugeNeedle = null, porthole = null;
  if (style === "rivet") {
    const barrel = mesh(new THREE.CylinderGeometry(0.22, 0.2, 0.5, 32), A.body); torso.add(barrel);
    for (const y of [-0.22, 0.22]) { const band = mesh(new THREE.TorusGeometry(0.215, 0.018, 10, 40), A.trim); band.rotation.x = Math.PI / 2; band.position.y = y; torso.add(band); }
    for (let i = 0; i < 14; i++) { const a = i / 14 * Math.PI * 2; for (const y of [-0.17, 0.17]) { const r = mesh(new THREE.SphereGeometry(0.014, 8, 6), A.trim, false); r.position.set(Math.sin(a) * 0.212, y, Math.cos(a) * 0.212); torso.add(r); } }
    const ring = mesh(new THREE.TorusGeometry(0.085, 0.02, 12, 32), A.trim); ring.position.set(0, 0.02, -0.205); torso.add(ring);
    porthole = mesh(new THREE.CircleGeometry(0.075, 32), mat.glassWarm.clone(), false); porthole.position.set(0, 0.02, -0.207); porthole.rotation.y = Math.PI; torso.add(porthole);
    const stack = mesh(new THREE.CylinderGeometry(0.03, 0.035, 0.16, 12), A.dark); stack.position.set(0.13, 0.3, 0.08); torso.add(stack);
  } else {
    const box = mesh(new THREE.BoxGeometry(0.44, 0.48, 0.32), A.body); torso.add(box);
    const plate = mesh(new THREE.BoxGeometry(0.3, 0.3, 0.02), A.trim); plate.position.set(0, 0.02, -0.165); torso.add(plate);
    const dial = mesh(new THREE.CircleGeometry(0.1, 32), mat.cream, false); dial.position.set(0, 0.03, -0.177); dial.rotation.y = Math.PI; torso.add(dial);
    const bezel = mesh(new THREE.TorusGeometry(0.1, 0.014, 10, 32), mat.brass); bezel.position.set(0, 0.03, -0.177); torso.add(bezel);
    gaugeNeedle = new THREE.Group(); gaugeNeedle.position.set(0, 0.03, -0.18); torso.add(gaugeNeedle);
    const needle = mesh(new THREE.BoxGeometry(0.01, 0.085, 0.004), mat.orange, false); needle.position.y = 0.035; gaugeNeedle.add(needle);
    for (const s of [-1, 1]) { const vent = mesh(new THREE.BoxGeometry(0.06, 0.24, 0.02), A.dark); vent.position.set(s * 0.19, 0, -0.16); torso.add(vent); }
  }

  // neck + spring-loaded head
  const neck = new THREE.Group(); neck.position.y = 1.04; lean.add(neck);
  const collar = mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.06, 24), A.trim); neck.add(collar);
  const coil = mesh(coilGeometry(), mat.steel); coil.position.y = 0.02; coil.scale.y = 0.001; neck.add(coil);
  const head = new THREE.Group(); head.position.y = 0.2; neck.add(head);
  if (style === "rivet") {
    const dome = mesh(new THREE.SphereGeometry(0.17, 32, 24), A.body); dome.scale.set(1, 0.95, 0.95); head.add(dome);
    const visor = mesh(new THREE.BoxGeometry(0.22, 0.045, 0.06), A.eye, false); visor.position.set(0, 0.02, -0.145); head.add(visor);
    const jaw = mesh(new THREE.BoxGeometry(0.2, 0.06, 0.12), A.dark); jaw.position.set(0, -0.11, -0.07); head.add(jaw);
    for (const s of [-1, 1]) { const ear = mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.05, 16), A.trim); ear.rotation.z = Math.PI / 2; ear.position.x = s * 0.17; head.add(ear); }
    const ant = mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.14, 8), mat.steel); ant.position.y = 0.21; head.add(ant);
    const bulb = mesh(new THREE.SphereGeometry(0.025, 12, 10), mat.glassWarm, false); bulb.position.y = 0.29; head.add(bulb);
  } else {
    const box = mesh(new THREE.BoxGeometry(0.3, 0.27, 0.27), A.body); head.add(box);
    const brow = mesh(new THREE.BoxGeometry(0.32, 0.04, 0.29), A.trim); brow.position.y = 0.13; head.add(brow);
    for (const s of [-1, 1]) {
      const eye = mesh(new THREE.CircleGeometry(0.04, 24), A.eye, false); eye.position.set(s * 0.07, 0.03, -0.137); eye.rotation.y = Math.PI; head.add(eye);
      const rim = mesh(new THREE.TorusGeometry(0.042, 0.008, 8, 24), mat.brass); rim.position.set(s * 0.07, 0.03, -0.137); head.add(rim);
      const bolt = mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.04, 6), mat.steel); bolt.rotation.z = Math.PI / 2; bolt.position.x = s * 0.17; head.add(bolt);
    }
    for (let i = 0; i < 4; i++) { const g = mesh(new THREE.BoxGeometry(0.15, 0.01, 0.01), A.dark, false); g.position.set(0, -0.06 - i * 0.02, -0.137); head.add(g); }
  }
  const headR = style === "rivet" ? 0.17 : 0.17;

  // arms: shoulder -> upper arm -> elbow -> forearm -> glove. Hanging direction is local -y.
  const arms = [];
  for (const s of [-1, 1]) {
    const shoulder = new THREE.Group(); shoulder.position.set(s * 0.29, 0.98, -0.02); shoulder.rotation.order = "YXZ"; lean.add(shoulder);
    const ball = mesh(new THREE.SphereGeometry(0.075, 18, 14), A.trim); shoulder.add(ball);
    const upper = mesh(new THREE.CylinderGeometry(0.045, 0.04, 0.31, 14), A.dark); upper.position.y = -0.16; shoulder.add(upper);
    const elbow = new THREE.Group(); elbow.position.y = -0.33; shoulder.add(elbow);
    const ej = mesh(new THREE.SphereGeometry(0.052, 14, 10), A.trim); elbow.add(ej);
    const fore = mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.3, 14), A.body); fore.position.y = -0.15; elbow.add(fore);
    const glove = new THREE.Group(); glove.position.y = -0.38; elbow.add(glove);
    const g1 = mesh(new THREE.SphereGeometry(0.085, 20, 16), A.glove); g1.scale.set(1, 1.15, 0.95); glove.add(g1);
    const cuff = mesh(new THREE.CylinderGeometry(0.06, 0.065, 0.05, 16), A.trim); cuff.position.y = 0.085; glove.add(cuff);
    arms.push({ shoulder, elbow, glove, side: s });
  }
  return { root, lean, neck, head, coil, arms, headR, gaugeNeedle, porthole, torso };
}

// ---------------------------------------------------------------- controllers (twin handles with thumb plungers)
function buildController(style) {
  const A = style === "rivet" ? { body: mat.copper, cap: mat.orange } : { body: mat.teal, cap: mat.cream };
  const g = new THREE.Group();
  const box = mesh(new THREE.BoxGeometry(0.9, 0.16, 0.34), A.body); box.position.y = 0.08; g.add(box);
  const lip = mesh(new THREE.BoxGeometry(0.94, 0.03, 0.38), mat.brass); lip.position.y = 0.16; g.add(lip);
  const handles = [];
  for (const s of [-1, 1]) {
    const pivot = new THREE.Group(); pivot.position.set(s * 0.25, 0.17, 0); g.add(pivot);
    const boot = mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.05, 18), mat.rubber); boot.position.y = 0.025; pivot.add(boot);
    const shaft = mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.18, 10), mat.steel); shaft.position.y = 0.12; pivot.add(shaft);
    const grip = mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.22, 18), mat.rubber); grip.position.y = 0.31; pivot.add(grip);
    for (let i = 0; i < 4; i++) { const r = mesh(new THREE.TorusGeometry(0.049, 0.006, 6, 18), mat.black, false); r.rotation.x = Math.PI / 2; r.position.y = 0.24 + i * 0.045; pivot.add(r); }
    const plunger = mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.05, 18), A.cap); plunger.position.y = 0.445; pivot.add(plunger);
    handles.push({ pivot, plunger });
  }
  return { g, handles };
}

// ---------------------------------------------------------------- the two fighters
const NAMES = ["Rivet", "Gauge"];
const fighters = [buildRobot("rivet"), buildRobot("gauge")];
const controllers = [buildController("rivet"), buildController("gauge")];
const GAP = 0.43;
fighters[0].root.position.set(0, 0, GAP); scene.add(fighters[0].root);
fighters[1].root.position.set(0, 0, -GAP); fighters[1].root.rotation.y = Math.PI; scene.add(fighters[1].root);
controllers[0].g.position.set(0, -0.01, RING + 0.32); scene.add(controllers[0].g);
controllers[1].g.position.set(0, -0.01, -RING - 0.32); controllers[1].g.rotation.y = Math.PI; scene.add(controllers[1].g);

// ---------------------------------------------------------------- Blender models (blender/build_models.py)
// The game starts with the simple built-in shapes above and swaps in the Blender models once they load.
function fromGltf(root, style) {
  const n = (name) => root.getObjectByName(name);
  root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  const arms = [-1, 1].map((side) => {
    const s = side < 0 ? "L" : "R";
    const shoulder = n("shoulder_" + s); shoulder.rotation.order = "YXZ";
    return { shoulder, elbow: n("elbow_" + s), glove: n("glove_" + s), side };
  });
  let porthole = n("porthole");
  if (porthole && porthole.isMesh) porthole.material = porthole.material.clone();
  else if (porthole) { porthole.traverse((o) => { if (o.isMesh) porthole = o; }); if (porthole.isMesh) porthole.material = porthole.material.clone(); }
  return { root, lean: n("lean"), neck: n("neck"), head: n("head"), coil: n("coil"), arms, headR: 0.17,
    gaugeNeedle: style === "gauge" ? n("needle") : null, porthole: style === "rivet" && porthole && porthole.isMesh ? porthole : null, torso: n("torso") };
}

function swap(oldRoot, newRoot) {
  newRoot.position.copy(oldRoot.position); newRoot.rotation.copy(oldRoot.rotation);
  scene.remove(oldRoot); scene.add(newRoot);
}

const loader = new GLTFLoader();
const load = (f) => new Promise((ok, bad) => loader.load(new URL("models/" + f, import.meta.url).href, (g) => ok(g.scene), undefined, bad));
Promise.all([load("rivet.glb"), load("gauge.glb"), load("controller.glb")]).then(([r, g, c]) => {
  ["rivet", "gauge"].forEach((style, i) => {
    const f = fromGltf(i === 0 ? r : g, style);
    if (!f.lean || !f.head || f.arms.some((a) => !a.shoulder || !a.elbow || !a.glove)) throw new Error("model is missing named pivots");
    swap(fighters[i].root, f.root); fighters[i] = f;
  });
  [c, c.clone(true)].forEach((root, i) => {
    root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    const handles = ["L", "R"].map((s) => ({ pivot: root.getObjectByName("handle_" + s), plunger: root.getObjectByName("plunger_" + s) }));
    swap(controllers[i].g, root); controllers[i] = { g: root, handles };
  });
  modelsReady = true;
}).catch((e) => console.warn("Using built-in robot shapes:", e));
let modelsReady = false;

// ---------------------------------------------------------------- simulation state
const newBot = () => ({ lx: 0, lz: 0, vx: 0, vz: 0, latch: 0, pop: 0, popV: 0, ko: false, flash: 0,
  arms: [{ e: 0, st: 0, hit: false, btn: false }, { e: 0, st: 0, hit: false, btn: false }] });
const S = { phase: "menu", t: 0, bots: [newBot(), newBot()], score: [0, 0], ev: [], evId: 0, winner: -1 };
const inputs = [{ lx: 0, lz: 0, pl: false, pr: false }, { lx: 0, lz: 0, pl: false, pr: false }];

let mode = "menu";       // cpu | local | host | guest
let mySide = 0;          // which robot this screen controls
let difficulty = 1;
let view = "behind";
let link = null, remoteSeen = 0, lastRemoteInput = null, lastEvSeen = 0;

// ---------------------------------------------------------------- audio
let AC = null;
function audio() { if (!AC) { try { AC = new AudioContext(); } catch { } } if (AC && AC.state === "suspended") AC.resume(); return AC; }
function noise(ac, dur) { const b = ac.createBuffer(1, ac.sampleRate * dur, ac.sampleRate); const d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; const s = ac.createBufferSource(); s.buffer = b; return s; }
function sfx(kind, strength = 1) {
  const ac = audio(); if (!ac) return; const t = ac.currentTime;
  const out = ac.createGain(); out.connect(ac.destination);
  if (kind === "whoosh") {
    const n = noise(ac, 0.14), f = ac.createBiquadFilter(); f.type = "bandpass"; f.Q.value = 2;
    f.frequency.setValueAtTime(500, t); f.frequency.exponentialRampToValueAtTime(2200, t + 0.1);
    out.gain.setValueAtTime(0.12, t); out.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
    n.connect(f).connect(out); n.start(t);
  } else if (kind === "clank" || kind === "thud") {
    const metal = kind === "clank";
    const freqs = metal ? [420, 1130, 1890, 2710] : [140, 230];
    out.gain.setValueAtTime(0.0001, t); out.gain.exponentialRampToValueAtTime(0.35 * strength, t + 0.004); out.gain.exponentialRampToValueAtTime(0.001, t + (metal ? 0.45 : 0.2));
    for (const fq of freqs) { const o = ac.createOscillator(); o.type = metal ? "square" : "sine"; o.frequency.value = fq * (0.95 + Math.random() * 0.1); const g = ac.createGain(); g.gain.value = 0.25; o.connect(g).connect(out); o.start(t); o.stop(t + 0.5); }
    const n = noise(ac, 0.06), f = ac.createBiquadFilter(); f.type = "highpass"; f.frequency.value = metal ? 2500 : 300; n.connect(f).connect(out); n.start(t);
  } else if (kind === "boing") {
    const o = ac.createOscillator(); o.type = "triangle";
    o.frequency.setValueAtTime(180, t);
    for (let i = 0; i < 10; i++) o.frequency.linearRampToValueAtTime(i % 2 ? 160 : 420 - i * 20, t + 0.06 * (i + 1));
    out.gain.setValueAtTime(0.3, t); out.gain.exponentialRampToValueAtTime(0.001, t + 0.8);
    o.connect(out); o.start(t); o.stop(t + 0.85);
  } else if (kind === "bell") {
    for (const [d, dt] of [[0, 0], [0, 0.32]]) {
      for (const [fq, a] of [[880, 0.3], [2010, 0.12], [3520, 0.06]]) {
        const o = ac.createOscillator(); o.frequency.value = fq; const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t + dt); g.gain.exponentialRampToValueAtTime(a, t + dt + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 1.2 + d);
        o.connect(g).connect(ac.destination); o.start(t + dt); o.stop(t + dt + 1.3);
      }
    }
  }
}

// ---------------------------------------------------------------- pose robots from state
const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), tmpC = new THREE.Vector3();
function poseBot(i) {
  const b = S.bots[i], f = fighters[i];
  f.lean.rotation.set(-b.lz * 0.3, 0, -b.lx * 0.34);
  b.arms.forEach((a, k) => {
    const arm = f.arms[k], e = a.e, s = arm.side;
    const ee = e * e * (3 - 2 * e);
    arm.shoulder.rotation.x = lerp(0.5, Math.PI / 2 + 0.24, ee);
    arm.shoulder.rotation.y = s * lerp(0.15, 0.42, ee);
    arm.elbow.rotation.x = lerp(1.95, 0.02, ee);
  });
  const p = Math.max(0, b.pop);
  f.head.position.y = 0.2 + p * 0.55;
  f.coil.scale.y = Math.max(0.001, p * 0.62);
  f.head.rotation.z = b.ko ? Math.sin(S.t * 9) * 0.15 * Math.exp(-(S.t - (b.koT || 0)) * 1.2) : 0;
  const hurt = b.latch / 100;
  if (f.gaugeNeedle) f.gaugeNeedle.rotation.z = lerp(1.2, -1.2, hurt);
  if (f.porthole) f.porthole.material.emissive.setRGB(1, lerp(0.48, 0.05, hurt), lerp(0.1, 0.02, hurt));
  // controller handles follow the hands
  const inp = inputs[i], c = controllers[i];
  c.handles.forEach((h, k) => {
    h.pivot.rotation.set(-inp.lz * 0.35, 0, -inp.lx * 0.35);
    const pressed = k === 0 ? inp.pl : inp.pr;
    h.plunger.position.y = lerp(h.plunger.position.y, pressed ? 0.415 : 0.445, 0.5);
  });
}

// ---------------------------------------------------------------- simulation (host / local)
function pushEvent(e) { e.id = ++S.evId; S.ev.push(e); if (S.ev.length > 12) S.ev.shift(); playEvent(e); }
function playEvent(e) {
  if (e.k === "whoosh") sfx("whoosh");
  else if (e.k === "head") sfx("clank", 1);
  else if (e.k === "body") sfx("thud", 0.8);
  else if (e.k === "ko") { sfx("clank", 1.2); sfx("boing"); setTimeout(() => sfx("bell"), 350); }
  else if (e.k === "bell") sfx("bell");
  if (e.k === "head" || e.k === "body" || e.k === "ko") { shake = Math.max(shake, e.k === "body" ? 0.4 : 1); S.bots[e.who].flash = 1; }
}

function step(dt) {
  S.t += dt;
  const fighting = S.phase === "fight";
  for (let i = 0; i < 2; i++) {
    const b = S.bots[i], inp = inputs[i];
    const tx = b.ko ? 0 : clamp(inp.lx, -1, 1), tz = b.ko ? -0.6 : clamp(inp.lz, -1, 1);
    b.vx += ((tx - b.lx) * 70 - b.vx * 11) * dt; b.vz += ((tz - b.lz) * 70 - b.vz * 11) * dt;
    b.lx = clamp(b.lx + b.vx * dt, -1.3, 1.3); b.lz = clamp(b.lz + b.vz * dt, -1.3, 1.3);
    // head spring
    const target = b.ko ? 1 : 0;
    b.popV += ((target - b.pop) * 220 - b.popV * (b.ko ? 7 : 18)) * dt; b.pop += b.popV * dt;
    if (!b.ko && b.pop < 0) { b.pop = 0; b.popV = 0; }
    b.latch = Math.max(0, b.latch - (fighting ? 1.2 : 30) * dt * (b.ko ? 0 : 1));
    b.flash = Math.max(0, b.flash - dt * 4);
    b.arms.forEach((a, k) => {
      const btn = k === 0 ? inp.pl : inp.pr;
      if (btn && !a.btn && fighting && !b.ko && (a.st === 0 || (a.st === 2 && a.e < 0.35))) { a.st = 1; a.hit = false; pushEvent({ k: "whoosh", who: i }); }
      a.btn = btn;
      if (a.st === 1) { a.e += dt / 0.085; if (a.e >= 1) { a.e = 1; a.st = 2; a.peak = true; } }
      else if (a.st === 2) { a.e -= dt / 0.2; if (a.e <= 0) { a.e = 0; a.st = 0; } }
    });
  }
  for (let i = 0; i < 2; i++) poseBot(i);
  scene.updateMatrixWorld();
  if (fighting) for (let i = 0; i < 2; i++) checkHits(i);
}

function checkHits(i) {
  const b = S.bots[i], o = S.bots[1 - i], f = fighters[i], of = fighters[1 - i];
  if (b.ko || o.ko) return;
  b.arms.forEach((a, k) => {
    const live = (a.st === 1 && a.e >= 0.7) || a.peak; a.peak = false;
    if (!live || a.hit) return;
    f.arms[k].glove.getWorldPosition(tmpA);
    of.head.getWorldPosition(tmpB);
    of.torso.getWorldPosition(tmpC);
    const dh = tmpA.distanceTo(tmpB), db = tmpA.distanceTo(tmpC);
    const side = f.arms[k].side * (i === 0 ? 1 : -1);
    if (dh < of.headR + 0.1) {
      a.hit = true; a.st = 2;
      const power = (18 + Math.random() * 10) * (1 + 0.35 * clamp(b.lz, 0, 1)) * (1 - 0.6 * clamp(dh - 0.12, 0, 0.15) / 0.15);
      o.latch += power;
      o.vz -= 5; o.vx -= side * 4 * (i === 0 ? 1 : -1);
      if (o.latch >= 100) {
        o.latch = 100; o.ko = true; o.koT = S.t; o.popV = 9;
        S.phase = "ko"; S.winner = i; S.score[i]++; S.koAt = S.t;
        pushEvent({ k: "ko", who: 1 - i });
      } else pushEvent({ k: "head", who: 1 - i });
    } else if (db < 0.3) {
      a.hit = true; a.st = 2; o.latch += 4; o.vz -= 2.5;
      pushEvent({ k: "body", who: 1 - i });
    }
  });
}

function resetRound() {
  for (const b of S.bots) { b.latch = 0; b.ko = false; b.vx = b.vz = 0; for (const a of b.arms) { a.e = 0; a.st = 0; } }
  S.phase = "count"; S.countAt = S.t; S.winner = -1;
}

// ---------------------------------------------------------------- CPU opponent
const ai = { wander: 0, wanderT: 0, dodgeT: 0, dodgeX: 0, nextPunch: 0, side: 0 };
function aiInput(dt, me) {
  const P = [{ react: 0.5, rate: 0.9, dodge: 0.15, aim: 0.35 }, { react: 0.28, rate: 1.6, dodge: 0.35, aim: 0.2 }, { react: 0.15, rate: 2.6, dodge: 0.6, aim: 0.1 }][difficulty];
  const b = S.bots[me], o = S.bots[1 - me], out = inputs[me];
  // where is the other robot's head, in my own left/right?
  fighters[1 - me].head.getWorldPosition(tmpB);
  fighters[me].root.worldToLocal(tmpB);
  ai.wanderT -= dt; if (ai.wanderT <= 0) { ai.wanderT = 0.6 + Math.random() * 1.2; ai.wander = (Math.random() * 2 - 1) * P.aim * 2; }
  let tx = clamp(tmpB.x / 0.38 + ai.wander, -1, 1), tz = 0.25;
  // dodge an incoming punch
  if (o.arms.some((a) => a.st === 1 && a.e < 0.4) && ai.dodgeT <= 0 && Math.random() < P.dodge) { ai.dodgeT = 0.45; ai.dodgeX = Math.random() < 0.5 ? -1 : 1; }
  if (ai.dodgeT > 0) { ai.dodgeT -= dt; tx = ai.dodgeX; tz = -0.8; }
  out.lx = lerp(out.lx, tx, clamp(dt / P.react, 0, 1));
  out.lz = lerp(out.lz, tz, clamp(dt / P.react, 0, 1));
  out.pl = out.pr = false;
  ai.nextPunch -= dt;
  if (S.phase === "fight" && ai.nextPunch <= 0 && ai.dodgeT <= 0 && Math.abs(tmpB.x) < 0.35) {
    ai.nextPunch = (0.25 + Math.random() * 0.9) / P.rate * 1.6;
    ai.side = Math.random() < 0.5 ? 0 : 1;
    if (ai.side === 0) out.pl = true; else out.pr = true;
  }
}

// ---------------------------------------------------------------- input: keyboard + hands
const keys = new Set();
addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  keys.add(e.code);
  if (e.code === "Space") { e.preventDefault(); requestRematch(); }
  if (e.code === "KeyV") { const opts = ["behind", "side", "high"]; view = opts[(opts.indexOf(view) + 1) % 3]; $("view").value = view; }
  if (e.code === "KeyC") hands.calibrate();
  if (e.code === "Escape") toggleMenu();
});
addEventListener("keyup", (e) => keys.delete(e.code));
const kb = (a, b) => (keys.has(b) ? 1 : 0) - (keys.has(a) ? 1 : 0);

const hands = new HandInput();
let handsOn = false;

function localInput(dt, side, scheme) {
  const out = inputs[side];
  const K = scheme === 2
    ? { x: kb("ArrowLeft", "ArrowRight"), z: kb("ArrowDown", "ArrowUp"), l: keys.has("Comma"), r: keys.has("Period") }
    : { x: kb("KeyA", "KeyD"), z: kb("KeyS", "KeyW"), l: keys.has("KeyQ"), r: keys.has("KeyE") };
  let lx = K.x, lz = K.z, pl = K.l, pr = K.r;
  if (scheme === 1 && handsOn) {
    const h = hands.out;
    if (h.ok) { lx = clamp(lx + h.lx, -1, 1); lz = clamp(lz + h.lz, -1, 1); }
    pl = pl || h.pl; pr = pr || h.pr;
  }
  const k = clamp(dt * 14, 0, 1);
  out.lx = lerp(out.lx, lx, k); out.lz = lerp(out.lz, lz, k); out.pl = pl; out.pr = pr;
}

function requestRematch() {
  if (mode === "guest") { link && link.send({ t: "rematch" }); return; }
  if (S.phase === "ko" && S.t - S.koAt > 1.2) resetRound();
}

// ---------------------------------------------------------------- networking
function startHost() {
  const code = newRoomCode();
  if (link) link.close();
  mode = "host"; mySide = 0; remoteSeen = 0;
  link = new Link(code, "host", onNet, (st, m) => {
    if (st === "peers") setStatus(m.remotes ? "Opponent connected" : "Waiting for opponent…");
    else if (st === "joined") setStatus("Room " + code + " — waiting for opponent…");
    else if (st === "offline") setStatus("Relay offline — retrying (same-browser tabs still work)");
    else if (st === "error") setStatus(m.msg || "Relay error");
  });
  const url = location.origin + location.pathname + "?join=" + code;
  $("roomInfo").innerHTML = `Room code <div class="code">${code}</div>Send your opponent this link:<br><a href="${url}" target="_blank">${url}</a><br>
    <button id="copyLink" style="margin-top:8px">Copy link</button> <button class="primary" id="goHost" style="margin-top:8px">Enter the ring</button>
    <div class="small" style="margin-top:6px">The CPU spars for the far robot until your opponent joins.</div>`;
  $("copyLink").onclick = () => navigator.clipboard && navigator.clipboard.writeText(url);
  $("goHost").onclick = () => { closeMenu(); resetRound(); };
  setStatus("Room " + code);
}

function startGuest(code) {
  if (!/^\d{6}$/.test(code)) { $("roomInfo").textContent = "Codes are 6 digits."; return; }
  if (link) link.close();
  mode = "guest"; mySide = 1; lastEvSeen = 0;
  link = new Link(code, "remote", onNet, (st) => {
    if (st === "nohost") setStatus("No match with code " + code + " on the relay (checking this browser's tabs…)");
    else if (st === "joined") setStatus("Joined room " + code);
    else if (st === "hostgone") setStatus("Host disconnected — waiting…");
    else if (st === "hostback") setStatus("Host is back");
    else if (st === "offline") setStatus("Relay offline — retrying…");
  });
  closeMenu();
  setStatus("Joining " + code + "…");
}

let lastStateAt = 0;
function onNet(m) {
  if (mode === "host") {
    if (m.t === "in") { remoteSeen = performance.now(); lastRemoteInput = m; }
    else if (m.t === "rematch") { if (S.phase === "ko" && S.t - S.koAt > 1.2) resetRound(); }
    else if (m.t === "hello") { remoteSeen = performance.now(); }
  } else if (mode === "guest" && m.t === "st") {
    lastStateAt = performance.now();
    S.phase = m.ph; S.score = m.sc; S.winner = m.w; S.countLeft = m.cl;
    m.b.forEach((r, i) => {
      const b = S.bots[i];
      b.lx = r[0]; b.lz = r[1]; b.arms[0].e = r[2]; b.arms[1].e = r[3]; b.pop = r[4]; b.latch = r[5];
      if (r[6] && !b.ko) b.koT = S.t;
      b.ko = !!r[6];
      if (i === 0) { inputs[0].lx = r[7]; inputs[0].lz = r[8]; inputs[0].pl = !!r[9]; inputs[0].pr = !!r[10]; }
    });
    for (const e of m.ev) if (e.id > lastEvSeen) { lastEvSeen = e.id; playEvent(e); }
  }
}

let sendAcc = 0;
function netTick(dt) {
  if (!link) return;
  sendAcc += dt; if (sendAcc < 1 / 30) return; sendAcc = 0;
  const r3 = (v) => Math.round(v * 1000) / 1000;
  if (mode === "host") {
    link.send({
      t: "st", ph: S.phase, sc: S.score, w: S.winner, cl: S.countLeft,
      b: S.bots.map((b, i) => [r3(b.lx), r3(b.lz), r3(b.arms[0].e), r3(b.arms[1].e), r3(b.pop), Math.round(b.latch), b.ko ? 1 : 0,
        r3(inputs[i].lx), r3(inputs[i].lz), inputs[i].pl ? 1 : 0, inputs[i].pr ? 1 : 0]),
      ev: S.ev.slice(-6),
    });
  } else if (mode === "guest") {
    const i = inputs[1];
    link.send({ t: "in", lx: r3(i.lx), lz: r3(i.lz), pl: i.pl ? 1 : 0, pr: i.pr ? 1 : 0 });
  }
}

// ---------------------------------------------------------------- UI
const banner = $("banner");
function showBanner(html) { if (banner.innerHTML !== html) banner.innerHTML = html; banner.style.opacity = html ? 1 : 0; }
function setStatus(s) { $("status").textContent = s; }
function closeMenu() { $("menu").classList.add("hidden"); audio(); }
function toggleMenu() { $("menu").classList.toggle("hidden"); }
$("menuBtn").onclick = () => { $("menu").classList.remove("hidden"); };

$("bCpu").onclick = () => { if (link) { link.close(); link = null; } mode = "cpu"; mySide = 0; S.score = [0, 0]; setStatus("vs CPU"); closeMenu(); resetRound(); };
$("bLocal").onclick = () => { if (link) { link.close(); link = null; } mode = "local"; mySide = 0; S.score = [0, 0]; setStatus("Two players"); closeMenu(); resetRound(); };
$("bHost").onclick = () => startHost();
$("bJoin").onclick = () => startGuest($("code").value.trim());
$("diff").onchange = (e) => (difficulty = +e.target.value);
$("view").onchange = (e) => (view = e.target.value);
$("thr").oninput = (e) => { hands.threshold = +e.target.value; $("thrV").textContent = e.target.value + "°"; };
$("depth").onchange = (e) => (hands.depthMode = e.target.value);
$("sens").oninput = (e) => (hands.sens = +e.target.value);
$("bCal").onclick = () => hands.calibrate();
$("bCam").onclick = async () => {
  if (handsOn) return;
  $("bCam").textContent = "Starting camera…";
  try {
    await hands.start($("video"));
    handsOn = true; $("cam").style.display = "block";
    $("bCam").textContent = "📷 Hand tracking on";
  } catch (err) {
    console.error(err);
    $("bCam").textContent = "Camera unavailable — tap to retry";
  }
};

const joinCode = new URLSearchParams(location.search).get("join");
if (joinCode) { $("code").value = joinCode; $("roomInfo").innerHTML = `You're invited to room <b>${joinCode}</b>. Turn on hand tracking if you like, then press <b>Join</b>.`; }

function updateHud() {
  $("b0").style.width = S.bots[0].latch + "%";
  $("b1").style.width = S.bots[1].latch + "%";
  $("score").textContent = S.score[0] + " — " + S.score[1];
  const me = mySide;
  $("help").innerHTML = handsOn
    ? "Thumb up = guard · thumb flat = punch<br>Move hands to sway / lean · C re-centres"
    : "Q / E punch · A D W S lean · Space rematch · V view";
  if (S.phase === "count") {
    const left = S.countLeft;
    showBanner(left > 0 ? String(left) : "BOUT!");
  } else if (S.phase === "fight") {
    showBanner(S.t - (S.fightAt || 0) < 0.6 && mode !== "guest" ? "BOUT!" : "");
  } else if (S.phase === "ko") {
    const won = S.winner === me || mode === "local";
    const who = NAMES[S.winner] || "";
    showBanner(`${mode === "local" ? who + " WINS" : won ? "YOU WIN" : "KNOCKED OUT"}<small>${who.toUpperCase()} POPPED THE LATCH · SPACE ${handsOn ? "OR BOTH THUMBS " : ""}FOR A REMATCH</small>`);
  } else showBanner("");
}

// ---------------------------------------------------------------- camera
let shake = 0;
const camPos = new THREE.Vector3(0, 2, 3), camLook = new THREE.Vector3(0, 1, 0);
function updateCamera(dt) {
  const flip = mySide === 1 ? -1 : 1;
  const me = S.bots[mySide];
  let p, l;
  if (view === "side") { p = new THREE.Vector3(3.1 * flip, 1.55, 0.25 * flip); l = new THREE.Vector3(0, 0.95, 0); }
  else if (view === "high") { p = new THREE.Vector3(0.001, 4.4, 1.6 * flip); l = new THREE.Vector3(0, 0.5, 0); }
  else { p = new THREE.Vector3(me.lx * 0.15 * flip, 2.5, 3.05 * flip); l = new THREE.Vector3(0, 0.62, -0.3 * flip); }
  const k = clamp(dt * 4, 0, 1);
  camPos.lerp(p, k); camLook.lerp(l, k);
  camera.position.copy(camPos);
  if (shake > 0) { camera.position.x += (Math.random() - 0.5) * 0.03 * shake; camera.position.y += (Math.random() - 0.5) * 0.03 * shake; shake = Math.max(0, shake - dt * 4); }
  camera.lookAt(camLook);
}

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false); camera.aspect = w / h;
  camera.fov = w / h < 1 ? 62 : 42; camera.updateProjectionMatrix();
}
addEventListener("resize", resize); resize();

// ---------------------------------------------------------------- controller inset (your twin handles)
const ctrlCam = new THREE.PerspectiveCamera(30, 2.2, 0.05, 20);
function renderControllerInset() {
  if (mode === "menu") return;
  const w = Math.min(340, innerWidth * 0.34), h = w / 2.2, x = (innerWidth - w) / 2, y = 10;
  const z = mySide === 1 ? -1 : 1, c = controllers[mySide].g.position;
  ctrlCam.position.set(0, 0.95, c.z + 0.95 * z); ctrlCam.lookAt(0, 0.3, c.z);
  renderer.setScissorTest(true);
  renderer.setScissor(x, y, w, h); renderer.setViewport(x, y, w, h);
  renderer.render(scene, ctrlCam);
  renderer.setScissorTest(false);
}

// ---------------------------------------------------------------- main loop
let prev = performance.now(), bothThumbsSince = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - prev) / 1000); prev = now;
  if (handsOn) {
    hands.update(now);
    const ctx = $("cam").getContext("2d"); hands.draw(ctx);
    // both thumbs held flat during the knockout screen = push the head back down
    if (hands.out.pl && hands.out.pr) { if (!bothThumbsSince) bothThumbsSince = now; if (now - bothThumbsSince > 600 && S.phase === "ko") { requestRematch(); bothThumbsSince = 0; } }
    else bothThumbsSince = 0;
  }

  if (mode === "guest") {
    localInput(dt, 1, 1);
    S.t += dt;
    for (let i = 0; i < 2; i++) { const b = S.bots[i]; b.flash = Math.max(0, b.flash - dt * 4); poseBot(i); }
    if (lastStateAt && performance.now() - lastStateAt > 3000) setStatus("Lost the host — waiting…");
  } else {
    if (mode === "menu") { inputs[0].lx = Math.sin(now / 900) * 0.6; inputs[1].lx = Math.sin(now / 1100 + 1) * 0.6; }
    else localInput(dt, 0, 1);
    if (mode === "cpu" || mode === "menu") aiInput(dt, 1);
    else if (mode === "local") localInput(dt, 1, 2);
    else if (mode === "host") {
      if (lastRemoteInput && performance.now() - remoteSeen < 2500) {
        const r = lastRemoteInput, o = inputs[1];
        o.lx = lerp(o.lx, r.lx, 0.5); o.lz = lerp(o.lz, r.lz, 0.5); o.pl = !!r.pl; o.pr = !!r.pr;
      } else aiInput(dt, 1);
    }
    if (mode === "menu" && S.phase === "menu") {
      // attract mode: both robots spar on their own
      const save = difficulty; difficulty = 0; aiInput(dt, 0); difficulty = save;
    }
    if (S.phase === "count") {
      const left = 3 - Math.floor(S.t - S.countAt);
      if (left !== S.countLeft) { S.countLeft = left; if (left === 0) pushEvent({ k: "bell" }); }
      if (S.t - S.countAt >= 3.4) { S.phase = "fight"; S.fightAt = S.t; }
    }
    step(dt);
  }
  netTick(dt);
  updateCamera(dt);
  updateHud();
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, innerWidth, innerHeight);
  renderer.render(scene, camera);
  renderControllerInset();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// for automated checks
window.__bout = { S, inputs, fighters, step, resetRound, setMode: (m) => (mode = m), get modelsReady() { return modelsReady; } };
