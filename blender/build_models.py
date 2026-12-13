"""Builds the Piston Bout models in Blender and exports them for the game.

Run with Blender (GUI or headless):
    blender --background --python blender/build_models.py
or with the bpy module:
    python blender/build_models.py

Writes blender/<name>.blend and docs/bout/models/<name>.glb for: rivet, gauge, controller.

The game animates named pivot empties, so keep these names and keep their rotations at zero:
  root > lean > torso, neck > coil, head ; lean > shoulder_L/R > elbow_L/R > glove_L/R
  gauge: torso > needle ; rivet: porthole (its material glows hotter as it takes hits)
  controller: handle_L/R > plunger_L/R
Robots face +Y in Blender (which is -Z in the game after the glTF Y-up conversion).
"""
import math
import os
import sys

import bpy  # must come before bmesh when run as a Python module
import bmesh
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_GLB = os.path.join(HERE, "..", "docs", "bout", "models")
os.makedirs(OUT_GLB, exist_ok=True)


# ------------------------------------------------------------------ helpers
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


MATS = {}


def material(name, color, metal=0.0, rough=0.5, emit=None, strength=0.0):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes.get("Principled BSDF")
    p.inputs["Base Color"].default_value = (*color, 1)
    p.inputs["Metallic"].default_value = metal
    p.inputs["Roughness"].default_value = rough
    if emit:
        p.inputs["Emission Color"].default_value = (*emit, 1)
        p.inputs["Emission Strength"].default_value = strength
    MATS[name] = m
    return m


def srgb(h):
    """hex sRGB -> linear tuple (Blender colors are linear)."""
    c = [((h >> s) & 255) / 255 for s in (16, 8, 0)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


def empty(name, parent=None, loc=(0, 0, 0)):
    o = bpy.data.objects.new(name, None)
    o.empty_display_size = 0.05
    bpy.context.collection.objects.link(o)
    o.parent = parent
    o.location = loc
    return o


def obj_from_bm(name, bm, mat, parent=None, loc=(0, 0, 0), rot=(0, 0, 0), smooth=True, angle=40):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.parent = parent
    o.location = loc
    o.rotation_euler = rot
    me.materials.append(mat)
    if smooth:
        for p in me.polygons:
            p.use_smooth = True
        try:
            me.set_sharp_from_angle(angle=math.radians(angle))
        except Exception:
            pass
    return o


def lathe(name, profile, mat, parent=None, loc=(0, 0, 0), rot=(0, 0, 0), seg=48, angle=40):
    """Revolve a (radius, z) profile around Z. Radius 0 endpoints become poles."""
    bm = bmesh.new()
    rings = []
    for r, z in profile:
        if r <= 1e-6:
            rings.append([bm.verts.new((0, 0, z))])
        else:
            rings.append([bm.verts.new((r * math.cos(2 * math.pi * i / seg), r * math.sin(2 * math.pi * i / seg), z)) for i in range(seg)])
    for a, b in zip(rings, rings[1:]):
        if len(a) == 1 and len(b) == 1:
            continue
        if len(a) == 1:
            for i in range(seg):
                bm.faces.new((a[0], b[(i + 1) % seg], b[i]))
        elif len(b) == 1:
            for i in range(seg):
                bm.faces.new((a[i], a[(i + 1) % seg], b[0]))
        else:
            for i in range(seg):
                bm.faces.new((a[i], a[(i + 1) % seg], b[(i + 1) % seg], b[i]))
    # cap open ends
    if len(rings[0]) > 1:
        bm.faces.new(list(reversed(rings[0])))
    if len(rings[-1]) > 1:
        bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return obj_from_bm(name, bm, mat, parent, loc, rot, angle=angle)


def rbox(name, size, mat, parent=None, loc=(0, 0, 0), rot=(0, 0, 0), bevel=0.02, seg=3):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    if bevel > 0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=min(bevel, min(size) * 0.49), segments=seg, profile=0.5, affect="EDGES")
    return obj_from_bm(name, bm, mat, parent, loc, rot, angle=35)


def sphere(name, r, mat, parent=None, loc=(0, 0, 0), scale=(1, 1, 1), seg=32, rings=16):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=r)
    bmesh.ops.scale(bm, vec=Vector(scale), verts=bm.verts)
    return obj_from_bm(name, bm, mat, parent, loc, angle=80)


def cyl(name, r1, r2, h, mat, parent=None, loc=(0, 0, 0), rot=(0, 0, 0), seg=32, bevel=0.0):
    """Cylinder along Z centred on loc; optional rounded rims."""
    b = min(bevel, h * 0.3)
    prof = [(0, -h / 2), (r1 - b, -h / 2)]
    if b:
        prof += [(r1 - b * 0.3, -h / 2 + b * 0.3), (r1, -h / 2 + b)]
    prof += [(r2, h / 2 - b)] if b else [(r1, -h / 2), (r2, h / 2)]
    if b:
        prof += [(r2 - b * 0.3, h / 2 - b * 0.3), (r2 - b, h / 2)]
    prof += [(0, h / 2)]
    return lathe(name, prof, mat, parent, loc, rot, seg)


def torus(name, R, r, mat, parent=None, loc=(0, 0, 0), rot=(0, 0, 0), seg=48, mseg=12):
    bm = bmesh.new()
    rings = []
    for i in range(seg):
        a = 2 * math.pi * i / seg
        ring = []
        for j in range(mseg):
            b = 2 * math.pi * j / mseg
            rr = R + r * math.cos(b)
            ring.append(bm.verts.new((rr * math.cos(a), rr * math.sin(a), r * math.sin(b))))
        rings.append(ring)
    for i in range(seg):
        a, c = rings[i], rings[(i + 1) % seg]
        for j in range(mseg):
            bm.faces.new((a[j], c[j], c[(j + 1) % mseg], a[(j + 1) % mseg]))
    return obj_from_bm(name, bm, mat, parent, loc, rot, angle=80)


def coil(name, mat, parent, turns=7, radius=0.07, height=1.0, wire=0.011):
    """Helix spring from z=0 to z=height (the game scales it along its length)."""
    bm = bmesh.new()
    steps, mseg = turns * 32, 8
    rings = []
    for i in range(steps + 1):
        t = i / steps
        a = t * turns * 2 * math.pi
        c = Vector((radius * math.cos(a), radius * math.sin(a), t * height))
        tang = Vector((-math.sin(a) * radius * turns * 2 * math.pi, math.cos(a) * radius * turns * 2 * math.pi, height)).normalized()
        n = Vector((math.cos(a), math.sin(a), 0))
        bnorm = tang.cross(n).normalized()
        rings.append([bm.verts.new(c + wire * (math.cos(2 * math.pi * j / mseg) * n + math.sin(2 * math.pi * j / mseg) * bnorm)) for j in range(mseg)])
    for a, c in zip(rings, rings[1:]):
        for j in range(mseg):
            bm.faces.new((a[j], a[(j + 1) % mseg], c[(j + 1) % mseg], c[j]))
    return obj_from_bm(name, bm, mat, parent, angle=80)


def save_and_export(name):
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, name + ".blend"))
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(OUT_GLB, name + ".glb"), export_format="GLB",
        export_apply=True, export_yup=True, export_cameras=False, export_lights=False,
    )
    print("wrote", name)


X90 = (math.pi / 2, 0, 0)   # lays a Z-axis shape along Y (pointing forward)
Y90 = (0, math.pi / 2, 0)   # lays a Z-axis shape along X (sideways)


# ------------------------------------------------------------------ shared parts
def arm(lean, side, P):
    s = "L" if side < 0 else "R"
    sh = empty("shoulder_" + s, lean, (side * 0.29, 0.02, 0.98))
    sphere("shoulderball_" + s, 0.078, P["trim"], sh)
    torus("shoulderring_" + s, 0.072, 0.012, P["dark"], sh, (0, 0, 0), Y90)
    lathe("upperarm_" + s, [(0, -0.02), (0.05, -0.02), (0.052, -0.06), (0.046, -0.2), (0.042, -0.31), (0, -0.31)], P["dark"], sh)
    torus("upperband_" + s, 0.049, 0.009, P["trim"], sh, (0, 0, -0.17))
    el = empty("elbow_" + s, sh, (0, 0, -0.33))
    sphere("elbowjoint_" + s, 0.055, P["trim"], el)
    lathe("forearm_" + s, [(0, -0.02), (0.044, -0.02), (0.05, -0.08), (0.056, -0.24), (0.05, -0.3), (0, -0.3)], P["body"], el)
    for k in range(3):
        torus(f"forerib_{s}{k}", 0.055, 0.006, P["trim"], el, (0, 0, -0.12 - k * 0.04))
    gl = empty("glove_" + s, el, (0, 0, -0.38))
    cyl("cuff_" + s, 0.064, 0.06, 0.05, P["trim"], gl, (0, 0, 0.085), bevel=0.01)
    sphere("mitt_" + s, 0.088, P["glove"], gl, (0, 0, -0.005), (1.0, 0.95, 1.15))
    sphere("thumb_" + s, 0.034, P["glove"], gl, (-side * 0.07, 0.035, 0.02), (1, 1, 1.5))
    torus("knuckle_" + s, 0.07, 0.008, P["gloveTrim"], gl, (0, 0.0, -0.03), X90)
    return sh


def neck_and_coil(lean, P, steel):
    nk = empty("neck", lean, (0, 0, 1.04))
    lathe("collar", [(0, -0.03), (0.125, -0.03), (0.12, 0.0), (0.095, 0.03), (0, 0.03)], P["trim"], nk)
    cs = empty("coil", nk, (0, 0, 0.02))
    coil("coilwire", steel, cs)
    cs.scale = (1, 1, 0.001)
    hd = empty("head", nk, (0, 0, 0.2))
    return hd


def base_and_legs(root, P, steel, boxy):
    lathe("base", [(0, 0), (0.3, 0), (0.31, 0.01), (0.3, 0.045), (0.27, 0.06), (0, 0.06)], steel, root)
    torus("basering", 0.285, 0.008, P["trim"], root, (0, 0, 0.05))
    lean = empty("lean", root, (0, 0, 0.06))
    for sd in (-1, 1):
        x = sd * 0.1
        if boxy:
            rbox(f"foot{sd}", (0.14, 0.22, 0.06), P["dark"], lean, (x, 0.03, 0.03), bevel=0.02)
            rbox(f"shin{sd}", (0.1, 0.1, 0.2), P["body"], lean, (x, 0, 0.16), bevel=0.02)
            rbox(f"thigh{sd}", (0.1, 0.1, 0.18), P["body"], lean, (x, 0, 0.38), bevel=0.02)
        else:
            rbox(f"foot{sd}", (0.13, 0.21, 0.06), P["dark"], lean, (x, 0.03, 0.03), bevel=0.025)
            # accordion bellows leg
            prof = [(0, 0.06)]
            for k in range(9):
                z = 0.06 + k * 0.042
                prof += [(0.058, z + 0.004), (0.072, z + 0.021), (0.058, z + 0.038)]
            prof += [(0, 0.44)]
            lathe(f"bellows{sd}", prof, P["dark"], lean, (x, 0, 0), angle=30)
        sphere(f"knee{sd}", 0.058, P["trim"], lean, (x, 0.012, 0.27))
    lathe("hips", [(0, 0.45), (0.14, 0.45), (0.165, 0.48), (0.16, 0.53), (0, 0.55)], P["trim"], lean)
    return lean


def wind_key(parent, mat, y, z):
    cyl("keyshaft", 0.014, 0.014, 0.08, mat, parent, (0, y - 0.04, z), X90, seg=16)
    for sd in (-1, 1):
        rbox(f"keywing{sd}", (0.07, 0.014, 0.05), mat, parent, (sd * 0.045, y - 0.085, z), bevel=0.006)
        torus(f"keyloop{sd}", 0.03, 0.008, mat, parent, (sd * 0.075, y - 0.085, z), X90, seg=24)


# ------------------------------------------------------------------ Rivet: copper boiler robot
def build_rivet():
    reset()
    MATS.clear()
    steel = material("steel", srgb(0x9AA3AD), 0.9, 0.3)
    P = dict(
        body=material("rivet_copper", srgb(0xB86B35), 0.85, 0.32),
        dark=material("rivet_copper_dark", srgb(0x6E3A1A), 0.8, 0.45),
        trim=material("rivet_brass", srgb(0xC9A24A), 0.9, 0.28),
        glove=material("rivet_glove", srgb(0xEFE2C4), 0.05, 0.55),
        gloveTrim=material("rivet_glove_seam", srgb(0xB89F78), 0.05, 0.6),
    )
    glow = material("rivet_glow", srgb(0xFFB347), 0.0, 0.2, srgb(0xFF7A1A), 6.0)
    black = material("black", srgb(0x15161A), 0.3, 0.6)

    root = empty("root")
    lean = base_and_legs(root, P, steel, boxy=False)
    torso = empty("torso", lean, (0, 0, 0.78))
    # boiler barrel with a slight belly
    lathe("barrel", [(0, -0.26), (0.19, -0.26), (0.205, -0.24), (0.222, -0.12), (0.226, 0.0), (0.222, 0.12), (0.205, 0.24), (0.17, 0.265), (0.11, 0.28), (0, 0.28)], P["body"], torso, angle=30)
    for z in (-0.22, -0.005, 0.22):
        torus(f"band{z}", 0.222 if z else 0.229, 0.016, P["trim"], torso, (0, 0, z))
    for i in range(16):
        a = 2 * math.pi * i / 16
        for z in (-0.18, 0.18):
            r = 0.222
            sphere(f"rivet{i}_{z}", 0.012, P["trim"], torso, (r * math.sin(a), r * math.cos(a), z), seg=10, rings=6)
    # porthole with glowing furnace glass
    torus("portring", 0.085, 0.02, P["trim"], torso, (0, 0.228, 0.07), X90)
    port = lathe("porthole", [(0, 0.0), (0.075, 0.0), (0.06, 0.012), (0, 0.016)], glow, torso, (0, 0.214, 0.07), (-math.pi / 2, 0, 0))
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        cyl(f"portbolt{k}", 0.011, 0.011, 0.02, steel, torso, (0.115 * math.cos(a), 0.222, 0.07 + 0.115 * math.sin(a)), X90, seg=6)
    # pressure valve and smokestack
    cyl("stack", 0.034, 0.03, 0.16, P["dark"], torso, (0.12, -0.07, 0.33), bevel=0.005)
    torus("stacklip", 0.036, 0.009, P["trim"], torso, (0.12, -0.07, 0.41))
    cyl("valve", 0.02, 0.02, 0.08, steel, torso, (-0.1, -0.05, 0.31))
    sphere("valvecap", 0.028, material("red", srgb(0xC8372D), 0.2, 0.35), torso, (-0.1, -0.05, 0.36), (1, 1, 0.6))
    wind_key(torso, P["trim"], -0.22, 0.0)

    head = neck_and_coil(lean, P, steel)
    lathe("dome", [(0, -0.12), (0.12, -0.12), (0.165, -0.08)] + [(0.175 * math.cos(t * math.pi / 32), 0.175 * math.sin(t * math.pi / 32)) for t in range(17)], P["body"], head, angle=30)
    torus("headband", 0.172, 0.012, P["trim"], head, (0, 0, -0.03))
    rbox("visorframe", (0.25, 0.04, 0.075), black, head, (0, 0.145, 0.02), bevel=0.015)
    rbox("visor", (0.22, 0.03, 0.045), glow, head, (0, 0.158, 0.02), bevel=0.012)
    rbox("jaw", (0.2, 0.12, 0.06), P["dark"], head, (0, 0.06, -0.12), bevel=0.02)
    for k in range(4):
        rbox(f"grille{k}", (0.15, 0.01, 0.006), black, head, (0, 0.121, -0.105 - k * 0.012), bevel=0)
    for sd in (-1, 1):
        cyl(f"ear{sd}", 0.048, 0.048, 0.05, P["trim"], head, (sd * 0.175, 0, 0), Y90, bevel=0.01)
        cyl(f"earbolt{sd}", 0.016, 0.016, 0.02, steel, head, (sd * 0.205, 0, 0), Y90, seg=6)
    cyl("antenna", 0.008, 0.006, 0.15, steel, head, (0, 0, 0.24), seg=12)
    sphere("bulb", 0.026, glow, head, (0, 0, 0.33))

    for sd in (-1, 1):
        arm(lean, sd, P)
    save_and_export("rivet")


# ------------------------------------------------------------------ Gauge: teal tin-plate robot with a chest dial
def build_gauge():
    reset()
    MATS.clear()
    steel = material("steel", srgb(0x9AA3AD), 0.9, 0.3)
    cream = material("gauge_cream", srgb(0xEFE2C4), 0.1, 0.45)
    P = dict(
        body=material("gauge_teal", srgb(0x23988A), 0.35, 0.33),
        dark=material("gauge_teal_dark", srgb(0x135A52), 0.4, 0.45),
        trim=cream,
        glove=material("gauge_glove", srgb(0xE0632B), 0.15, 0.4),
        gloveTrim=material("gauge_glove_seam", srgb(0x9C3A14), 0.15, 0.5),
    )
    brass = material("brass", srgb(0xC9A24A), 0.9, 0.28)
    eye = material("gauge_eye", srgb(0x9FF2FF), 0.0, 0.2, srgb(0x31D6FF), 6.0)
    dialface = material("gauge_dialface", srgb(0xF7F0DE), 0.0, 0.5)
    ink = material("ink", srgb(0x1B1B1F), 0.0, 0.6)
    orange = P["glove"]

    root = empty("root")
    lean = base_and_legs(root, P, steel, boxy=True)
    torso = empty("torso", lean, (0, 0, 0.78))
    rbox("chest", (0.44, 0.32, 0.48), P["body"], torso, bevel=0.045, seg=4)
    rbox("plate", (0.3, 0.02, 0.32), cream, torso, (0, 0.165, 0.02), bevel=0.012)
    cyl("dial", 0.1, 0.1, 0.012, dialface, torso, (0, 0.178, 0.03), X90, seg=48)
    torus("bezel", 0.102, 0.014, brass, torso, (0, 0.182, 0.03), X90)
    for k in range(11):
        a = math.radians(-120 + k * 24)
        col = orange if k >= 8 else ink
        rbox(f"tick{k}", (0.006, 0.004, 0.02 if k % 5 == 0 else 0.013), col, torso,
             (0.082 * math.sin(a), 0.186, 0.03 + 0.082 * math.cos(a)), (0, -a, 0), bevel=0)
    nd = empty("needle", torso, (0, 0.188, 0.03))
    rbox("needlebar", (0.009, 0.004, 0.085), orange, nd, (0, 0, 0.035), bevel=0)
    cyl("needlehub", 0.012, 0.012, 0.01, ink, nd, (0, 0.002, 0), X90, seg=16)
    for sd in (-1, 1):
        for k in range(5):
            rbox(f"vent{sd}{k}", (0.012, 0.03, 0.2), P["dark"], torso, (sd * 0.222, 0.1 - k * 0.045, 0), bevel=0.004)
        sphere(f"lamp{sd}", 0.022, eye, torso, (sd * 0.15, 0.17, 0.2))
    rbox("beltline", (0.46, 0.34, 0.03), cream, torso, (0, 0, -0.2), bevel=0.012)
    wind_key(torso, brass, -0.16, 0.05)

    head = neck_and_coil(lean, P, steel)
    rbox("skull", (0.3, 0.27, 0.27), P["body"], head, bevel=0.035, seg=4)
    rbox("brow", (0.32, 0.29, 0.045), cream, head, (0, 0, 0.13), bevel=0.015)
    for sd in (-1, 1):
        x = sd * 0.07
        cyl(f"eye{sd}", 0.042, 0.042, 0.02, eye, head, (x, 0.135, 0.03), X90, seg=32, bevel=0.006)
        torus(f"eyerim{sd}", 0.044, 0.009, brass, head, (x, 0.145, 0.03), X90)
        sphere(f"pupil{sd}", 0.012, ink, head, (x, 0.15, 0.03))
        cyl(f"bolt{sd}", 0.03, 0.03, 0.04, steel, head, (sd * 0.165, 0, 0), Y90, seg=6)
    for k in range(4):
        rbox(f"mouth{k}", (0.15, 0.012, 0.01), P["dark"], head, (0, 0.137, -0.06 - k * 0.02), bevel=0.003)
    cyl("aerialbase", 0.025, 0.03, 0.03, brass, head, (0.08, 0, 0.17))
    cyl("aerial", 0.006, 0.006, 0.12, steel, head, (0.08, 0, 0.24), seg=10)
    sphere("aerialtip", 0.02, orange, head, (0.08, 0, 0.31))

    for sd in (-1, 1):
        arm(lean, sd, P)
    save_and_export("gauge")


# ------------------------------------------------------------------ controller with twin thumb-plunger handles
def build_controller():
    reset()
    MATS.clear()
    steel = material("steel", srgb(0x9AA3AD), 0.9, 0.3)
    brass = material("brass", srgb(0xC9A24A), 0.9, 0.28)
    rubber = material("rubber", srgb(0x1D1D20), 0.0, 0.85)
    cream = material("cream", srgb(0xEFE2C4), 0.1, 0.45)
    shell = material("shell", srgb(0x2B2F3A), 0.5, 0.35)
    cap = material("cap", srgb(0xE0632B), 0.2, 0.35)

    root = empty("root")
    rbox("console", (0.9, 0.34, 0.16), shell, root, (0, 0, 0.08), bevel=0.04, seg=4)
    rbox("lip", (0.94, 0.38, 0.03), brass, root, (0, 0, 0.16), bevel=0.012)
    rbox("badge", (0.22, 0.01, 0.06), cream, root, (0, 0.171, 0.085), bevel=0.008)
    for sd in (-1, 1):
        s = "L" if sd < 0 else "R"
        h = empty("handle_" + s, root, (sd * 0.25, 0, 0.17))
        lathe("boot_" + s, [(0, 0), (0.085, 0), (0.08, 0.015), (0.06, 0.03), (0.04, 0.045), (0.025, 0.055), (0, 0.055)], rubber, h)
        cyl("shaft_" + s, 0.018, 0.018, 0.18, steel, h, (0, 0, 0.12), seg=16)
        prof = [(0, 0.2), (0.042, 0.2)]
        for k in range(5):
            z = 0.21 + k * 0.04
            prof += [(0.05, z + 0.005), (0.053, z + 0.02), (0.05, z + 0.035)]
        prof += [(0.046, 0.415), (0.032, 0.42), (0, 0.42)]
        lathe("grip_" + s, prof, rubber, h, angle=30)
        torus("gripcollar_" + s, 0.046, 0.008, brass, h, (0, 0, 0.205))
        pl = empty("plunger_" + s, h, (0, 0, 0.445))
        lathe("plungercap_" + s, [(0, -0.025), (0.038, -0.025), (0.042, -0.015), (0.042, 0.012), (0.034, 0.025), (0, 0.028)], cap, pl)
    save_and_export("controller")


def render_preview(path):
    """Studio render of both robots facing each other (for the README / a quick look)."""
    reset()
    MATS.clear()
    scene = bpy.context.scene
    for name, x, rz in (("rivet", -0.42, -math.pi / 2 - 0.55), ("gauge", 0.42, math.pi / 2 + 0.55)):
        bpy.ops.import_scene.gltf(filepath=os.path.join(OUT_GLB, name + ".glb"))
        roots = [o for o in bpy.context.selected_objects if o.parent is None]
        for r in roots:
            r.location.x = x
            r.rotation_mode = "XYZ"
            r.rotation_euler = (0, 0, rz)
    floor_mat = material("floor", srgb(0x22304F), 0.0, 0.8)
    bpy.ops.mesh.primitive_plane_add(size=6)
    bpy.context.object.data.materials.append(floor_mat)
    cam_data = bpy.data.cameras.new("cam")
    cam = bpy.data.objects.new("cam", cam_data)
    scene.collection.objects.link(cam)
    cam.location = (0, -3.4, 1.25)
    cam.rotation_euler = (math.radians(84), 0, 0)
    cam_data.lens = 50
    scene.camera = cam
    for loc, energy, col in (((1.5, -2, 3.5), 900, (1, 0.95, 0.88)), ((-2.5, 1.5, 2), 400, (1, 0.6, 0.35)), ((2.5, 1.5, 2), 400, (0.35, 0.8, 1))):
        ld = bpy.data.lights.new("l", "AREA")
        ld.energy = energy
        ld.color = col
        ld.size = 1.5
        lo = bpy.data.objects.new("l", ld)
        lo.location = loc
        lo.rotation_euler = (Vector((0, 0, 0.9)) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(lo)
    world = bpy.data.worlds.new("w")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.012, 0.014, 0.022, 1)
    scene.world = world
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 48
    scene.cycles.use_denoising = True
    scene.render.resolution_x, scene.render.resolution_y = 1200, 800
    scene.view_settings.view_transform = "AgX"
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    build_rivet()
    build_gauge()
    build_controller()
    if "--preview" in sys.argv:
        render_preview(sys.argv[sys.argv.index("--preview") + 1])
