#!/usr/bin/env python3
"""Builds a low-poly G-Wagon as a GLB, laid out like the lpc_*.glb cars.

    python3 tools/models/gwagon.py src/assets/lpc_gwagon.glb

A Body and four wheels (FLW, FRW, RLW, RRW) under RootNode, facing +z with the car's left at +x, the
road at y = 0, real size in metres. Three materials share one small palette: paint, Windows, Emission.
"""
import json, math, struct, sys, zlib

# The same few colours as the other cars: one paint, black trim, dark glass, white lamps front and back.
PALETTE = dict(paint=(22, 92, 52), black=(26, 26, 28), silver=(200, 202, 206), glass=(32, 32, 34), white=(255, 255, 255))
NAMES = list(PALETTE)
MATERIALS = ["Material", "Emission", "Windows"]

WHEELBASE, TRACK, RADIUS, TYRE = 2.89, 1.654, 0.392, 0.285
FRONT, REAR = WHEELBASE / 2, -WHEELBASE / 2
SIDE, FLARE = 0.83, 0.985           # half widths of the body and over the arches
SILL, BELT, ROOF = 0.44, 1.20, 1.93


class Mesh:
    def __init__(self):
        self.faces = {m: [] for m in MATERIALS}

    def face(self, points, colour, out, material="Material"):
        """A flat polygon, turned to face `out`."""
        a, b, c = points[0], points[1], points[2]
        n = cross(sub(b, a), sub(c, a))
        if dot(n, out) < 0:
            points = points[::-1]
        self.faces[material].append((points, colour))

    def pair(self, points, colour, out, material="Material"):
        """The same on both sides of the car."""
        self.face(points, colour, out, material)
        self.face([(-x, y, z) for x, y, z in points], colour, (-out[0], out[1], out[2]), material)

    def box(self, lo, hi, colour, material="Material", taper=0.0, mirror=False, skip=""):
        """A box. Taper draws in the top. Skip names sides that nobody sees: x X y Y z Z."""
        (x0, y0, z0), (x1, y1, z1), t = lo, hi, taper
        p = lambda i, j, k: ((x1 - (t if j else 0)) if i else (x0 + (t if j else 0)), y1 if j else y0, (z1 - (t if j else 0)) if k else (z0 + (t if j else 0)))
        sides = dict(x=([p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], (-1, 0, 0)), X=([p(1, 0, 0), p(1, 0, 1), p(1, 1, 1), p(1, 1, 0)], (1, 0, 0)),
                     y=([p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)], (0, -1, 0)), Y=([p(0, 1, 0), p(1, 1, 0), p(1, 1, 1), p(0, 1, 1)], (0, 1, 0)),
                     z=([p(0, 0, 0), p(1, 0, 0), p(1, 1, 0), p(0, 1, 0)], (0, 0, -1)), Z=([p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], (0, 0, 1)))
        for name, (points, out) in sides.items():
            if name not in skip:
                (self.pair if mirror else self.face)(points, colour, out, material)

    def disc(self, centre, axis, radius, colour, sides=12, material="Material", inner=0.0, phase=0.5):
        rim = ring(centre, axis, radius, sides, phase)
        if inner:
            hole = ring(centre, axis, inner, sides, phase)
            for i in range(sides):
                j = (i + 1) % sides
                self.face([rim[i], rim[j], hole[j], hole[i]], colour, axis, material)
        else:
            self.face(rim, colour, axis, material)

    def tube(self, a, b, ra, rb, colour, sides=12, phase=0.5):
        axis = sub(b, a)
        ra_, rb_ = ring(a, axis, ra, sides, phase), ring(b, axis, rb, sides, phase)
        for i in range(sides):
            j = (i + 1) % sides
            mid = scale(add(add(ra_[i], ra_[j]), add(rb_[i], rb_[j])), 0.25)
            out = sub(mid, scale(add(a, b), 0.5))
            if abs(ra - rb) > 1e-6 and dot(axis, axis) < 1e-8:
                out = axis
            self.face([ra_[i], ra_[j], rb_[j], rb_[i]], colour, out)

    def triangles(self):
        return sum(len(p) - 2 for f in self.faces.values() for p, _ in f)


add = lambda a, b: tuple(x + y for x, y in zip(a, b))
sub = lambda a, b: tuple(x - y for x, y in zip(a, b))
scale = lambda a, k: tuple(x * k for x in a)
dot = lambda a, b: sum(x * y for x, y in zip(a, b))
cross = lambda a, b: (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])
def unit(a):
    n = math.sqrt(dot(a, a)) or 1
    return scale(a, 1 / n)


def ring(centre, axis, radius, sides, phase=0.5):
    n = unit(axis)
    u = unit(cross((0, 1, 0), n)) if abs(n[1]) < 0.9 else (1, 0, 0)
    v = cross(n, u)
    return [add(centre, add(scale(u, radius * math.cos(2 * math.pi * (i + phase) / sides)), scale(v, radius * math.sin(2 * math.pi * (i + phase) / sides)))) for i in range(sides)]


def arch(axle, radius, steps=8, squash=1.0):
    """Points over a wheel from back to front: the opening in the body side."""
    return [(axle - radius * math.cos(math.pi * i / steps), RADIUS + radius * squash * math.sin(math.pi * i / steps)) for i in range(steps + 1)]


def body():
    m = Mesh()
    X, OUT = SIDE, (1, 0, 0)
    tail, nose = -2.20, 1.98            # where the flat sides end; the corners are cut off beyond
    tail_end, nose_end, corner = -2.26, 2.06, 0.75

    # ---- sides, with openings for the wheels. Split at the belt-line crease.
    r = 0.47
    rear, front = arch(REAR, r), arch(FRONT, r)
    crease = 0.98
    def column(z0, y0, z1, y1):         # from the lower edge up to the crease
        m.pair([(X, y0, z0), (X, y1, z1), (X, crease, z1), (X, crease, z0)], "paint", OUT)
    column(tail, 0.52, rear[0][0], 0.52)
    for a, b in list(zip(rear, rear[1:])) + list(zip(front, front[1:])):
        column(a[0], a[1], b[0], b[1])
    column(rear[-1][0], SILL, front[0][0], SILL)
    column(front[-1][0], 0.56, nose, 0.56)
    m.pair([(X, crease, tail), (X, crease, nose), (X, BELT - 0.06, nose), (X, BELT, 0.80), (X, BELT, tail)], "paint", OUT)
    # Wheel wells: a dark tunnel inside each opening.
    for points in (rear, front):
        for (z0, y0), (z1, y1) in zip(points, points[1:]):
            m.pair([(X, y0, z0), (X, y1, z1), (0.44, y1, z1), (0.44, y0, z0)], "black", (0, -1, 0) if 0.3 < (z0 - points[0][0]) / (2 * r) < 0.7 else (0, -0.5, (points[4][0] - z0) or 1))
        m.pair([(0.44, y, z) for z, y in points], "black", OUT)
    # Flared arches: the box-shaped lips that make it look like one of these.
    for axle in (REAR, FRONT):
        inner, outer = arch(axle, r - 0.005, 6), arch(axle, r + 0.10, 6, 0.97)
        for i in range(6):
            (a, b), (c, d) = (inner[i], inner[i + 1]), (outer[i], outer[i + 1])
            side = lambda p, x: (x, p[1], p[0])
            m.pair([side(a, FLARE), side(b, FLARE), side(d, FLARE - 0.012), side(c, FLARE - 0.012)], "paint", OUT)
            mid = ((c[0] + d[0]) / 2 - axle, (c[1] + d[1]) / 2 - RADIUS)
            m.pair([side(c, FLARE - 0.012), side(d, FLARE - 0.012), side(d, X), side(c, X)], "paint", (0.2, mid[1], mid[0]))
            m.pair([side(a, FLARE), side(b, FLARE), side(b, X - 0.02), side(a, X - 0.02)], "black", (0, -mid[1], -mid[0]))
        for p, q, s in ((inner[0], outer[0], -1), (inner[-1], outer[-1], 1)):
            m.pair([(FLARE, p[1], p[0]), (FLARE - 0.012, q[1], q[0]), (X, q[1], q[0]), (X, p[1], p[0])], "black", (0, -1, 0))

    # ---- corners, nose and tail
    for z, end, out in ((nose, nose_end, 1), (tail, tail_end, -1)):
        top = BELT - 0.06 if out > 0 else BELT
        m.pair([(X, 0.52, z), (corner, 0.52, end), (corner, top, end), (X, top, z)], "paint", (0.7, 0, 0.7 * out))
        m.face([(-corner, 0.52, end), (corner, 0.52, end), (corner, top, end), (-corner, top, end)], "paint", (0, 0, out))
    m.box((-0.78, 0.30, tail + 0.1), (0.78, 0.47, nose - 0.1), "black", skip="Y")

    # ---- bonnet: a flat raised panel between two lower wings
    cowl, wing, hood = 0.80, BELT - 0.06, 0.60
    m.pair([(X, wing, nose), (corner, wing, nose_end), (hood + 0.02, wing, nose_end), (hood + 0.02, BELT - 0.015, cowl), (X, BELT, cowl)], "paint", (0, 1, 0))
    m.face([(-hood + 0.03, 1.215, nose_end - 0.06), (hood - 0.03, 1.215, nose_end - 0.06), (hood - 0.03, 1.262, cowl), (-hood + 0.03, 1.262, cowl)], "paint", (0, 1, 0))
    m.pair([(hood - 0.03, 1.215, nose_end - 0.06), (hood - 0.03, 1.262, cowl), (hood + 0.02, BELT - 0.015, cowl), (hood + 0.02, wing, nose_end)], "paint", OUT)
    m.face([(-hood + 0.03, 1.215, nose_end - 0.06), (hood - 0.03, 1.215, nose_end - 0.06), (hood + 0.02, wing, nose_end), (-hood - 0.02, wing, nose_end)], "paint", (0, 0.4, 1))
    # Twin power bulges and the vent at the windscreen.
    m.pair([(0.14, 1.226, 1.94), (0.40, 1.226, 1.94), (0.36, 1.283, 1.78), (0.18, 1.283, 1.78)], "paint", (0, 0.5, 1))
    m.pair([(0.18, 1.283, 1.78), (0.36, 1.283, 1.78), (0.36, 1.298, 1.02), (0.18, 1.298, 1.02)], "paint", (0, 1, 0))
    m.pair([(0.36, 1.283, 1.78), (0.40, 1.226, 1.94), (0.40, 1.254, 0.94), (0.36, 1.298, 1.02)], "paint", (1, 0.4, 0))
    m.pair([(0.18, 1.283, 1.78), (0.14, 1.226, 1.94), (0.14, 1.254, 0.94), (0.18, 1.298, 1.02)], "paint", (-1, 0.4, 0))
    m.pair([(0.18, 1.298, 1.02), (0.36, 1.298, 1.02), (0.40, 1.254, 0.94), (0.14, 1.254, 0.94)], "paint", (0, 0.5, -1))
    m.face([(-0.54, 1.266, 0.92), (0.54, 1.266, 0.92), (0.54, 1.270, 0.81), (-0.54, 1.270, 0.81)], "black", (0, 1, 0))
    # Indicators standing on the wings.
    m.box((0.655, wing - 0.02, 1.74), (0.775, wing + 0.075, 1.93), "white", "Emission", taper=0.018, mirror=True, skip="y")
    m.box((0.645, wing - 0.02, 1.70), (0.785, wing + 0.012, 1.95), "black", mirror=True, skip="y")

    # ---- cabin: upright, with the screen barely leaning
    x0, x1 = X - 0.015, 0.715                      # half widths at the belt and under the roof
    y0, y1 = BELT, ROOF - 0.07
    a_low, a_top, d_low, d_top = cowl, 0.53, tail_end + 0.02, -2.19
    at = lambda t: x0 + (x1 - x0) * t              # width part of the way up
    def on_side(z, t):                             # z given at the belt and the roof lines by blending
        return (at(t), y0 + (y1 - y0) * t, z)
    m.pair([on_side(a_low, 0), on_side(d_low, 0), on_side(d_top, 1), on_side(a_top, 1)], "paint", OUT)
    m.pair([(X, BELT, a_low), (X, BELT, tail), (x0, y0, d_low), (x0, y0, a_low)], "paint", (0, 1, 0))
    m.face([(-x0, y0, a_low), (x0, y0, a_low), (x1, y1, a_top), (-x1, y1, a_top)], "paint", (0, 0.3, 1))
    m.face([(-x0, y0, d_low), (x0, y0, d_low), (x1, y1, d_top), (-x1, y1, d_top)], "paint", (0, 0, -1))
    m.face([(-corner, BELT, tail_end), (corner, BELT, tail_end), (x0, y0, d_low), (-x0, y0, d_low)], "paint", (0, 1, 0))
    # Roof with cut edges, gutters, and three ribs.
    e = 0.055
    m.face([(-x1 + e, ROOF, a_top - 0.10), (x1 - e, ROOF, a_top - 0.10), (x1 - e, ROOF, d_top + 0.07), (-x1 + e, ROOF, d_top + 0.07)], "paint", (0, 1, 0))
    m.pair([(x1, y1, a_top), (x1, y1, d_top), (x1 - e, ROOF, d_top + 0.07), (x1 - e, ROOF, a_top - 0.10)], "paint", (0.7, 0.7, 0))
    m.face([(-x1, y1, a_top), (x1, y1, a_top), (x1 - e, ROOF, a_top - 0.10), (-x1 + e, ROOF, a_top - 0.10)], "paint", (0, 0.7, 0.7))
    m.face([(-x1, y1, d_top), (x1, y1, d_top), (x1 - e, ROOF, d_top + 0.07), (-x1 + e, ROOF, d_top + 0.07)], "paint", (0, 0.7, -0.7))
    m.box((x1 - 0.005, y1 - 0.014, d_top + 0.02), (x1 + 0.024, y1 + 0.010, a_top - 0.01), "black", mirror=True, skip="x")
    for x in (-0.36, 0.0, 0.36):
        m.box((x - 0.05, ROOF - 0.002, -1.95), (x + 0.05, ROOF + 0.014, 0.18), "paint", taper=0.012, skip="y")

    # ---- glass, a hair outside the panels, in black surrounds
    def window(z00, z01, z10, z11, low, high):
        for grow, lift, colour, material in ((0.022, 0.005, "black", "Material"), (0, 0.010, "glass", "Windows")):
            t0, t1 = low - grow / (y1 - y0), high + grow / (y1 - y0)
            p = [on_side(z00 + grow, t0), on_side(z01 - grow, t0), on_side(z11 - grow, t1), on_side(z10 + grow, t1)]
            m.pair([(x + lift, y, z) for x, y, z in p], colour, OUT, material)
    window(0.65, -0.26, 0.48, -0.26, 0.05, 0.90)   # front door
    window(-0.36, -1.12, -0.36, -1.12, 0.05, 0.90) # back door
    window(-1.25, -2.10, -1.25, -2.07, 0.05, 0.90) # load space
    def across(z_low, z_top, half_low, half_top, low, high, out):
        z = lambda t: z_low + (z_top - z_low) * t
        for grow, lift, colour, material in ((0.025, 0.005, "black", "Material"), (0, 0.010, "glass", "Windows")):
            t0, t1 = low - grow / (y1 - y0), high + grow / (y1 - y0)
            m.face([(-half_low - grow, y0 + (y1 - y0) * t0, z(t0) + lift * out), (half_low + grow, y0 + (y1 - y0) * t0, z(t0) + lift * out),
                    (half_top + grow, y0 + (y1 - y0) * t1, z(t1) + lift * out), (-half_top - grow, y0 + (y1 - y0) * t1, z(t1) + lift * out)], colour, (0, 0.2, out), material)
    across(a_low, a_top, 0.735, 0.645, 0.08, 0.92, 1)
    across(d_low, d_top, 0.63, 0.57, 0.12, 0.88, -1)

    # ---- doors: seams, handles, and the long rubbing strip
    for z in (0.74, -0.31, -1.185):
        low = SILL + 0.02 if z > -1 else 0.86
        m.pair([(X + 0.003, low, z - 0.007), (X + 0.003, low, z + 0.007), (X + 0.003, BELT, z + 0.007), (X + 0.003, BELT, z - 0.007)], "black", OUT)
    for z in (-0.20, -1.07):
        m.box((X, 1.075, z - 0.09), (X + 0.035, 1.115, z + 0.09), "black", taper=0.008, mirror=True, skip="x")
    for z0, z1 in ((-0.90, 0.90), (tail + 0.02, REAR - r - 0.12), (FRONT + r + 0.115, nose - 0.005)):
        m.box((X, 0.835, z0), (X + 0.030, 0.925, z1), "black", taper=0.006, mirror=True, skip="x")
    # Running boards, and the exhausts coming out under the back doors.
    m.box((X - 0.05, 0.315, -0.86), (X + 0.135, 0.365, 0.86), "black", mirror=True)
    for s in (1, -1):
        for z in (-0.62, -0.74):
            m.tube((s * 0.72, 0.275, z), (s * 0.945, 0.275, z), 0.042, 0.042, "silver", 6)
            m.disc((s * 0.946, 0.275, z), (s, 0, 0), 0.032, "black", 6)
    # Mirrors.
    m.box((x0 - 0.01, 1.255, 0.52), (x0 + 0.11, 1.30, 0.585), "black", mirror=True, skip="x")
    m.box((x0 + 0.055, 1.265, 0.50), (x0 + 0.235, 1.475, 0.605), "paint", taper=0.014, mirror=True)
    m.pair([(x0 + 0.075, 1.285, 0.497), (x0 + 0.215, 1.285, 0.497), (x0 + 0.205, 1.45, 0.509), (x0 + 0.085, 1.45, 0.509)], "silver", (0, 0, -1))

    # ---- face: slatted grille, round lamps, square bumper
    z = nose_end
    m.box((-0.40, 0.735, z - 0.01), (0.40, 1.095, z + 0.035), "black", taper=0.010, skip="z")
    for i in range(3):
        m.box((-0.36, 0.785 + i * 0.105, z + 0.03), (0.36, 0.825 + i * 0.105, z + 0.050), "silver", skip="zxX")
    for s in (1, -1):
        c = (s * 0.575, 0.925, z)
        m.tube(c, add(c, (0, 0, 0.030)), 0.150, 0.142, "black", 12)
        m.disc(add(c, (0, 0, 0.030)), (0, 0, 1), 0.142, "black", 12, inner=0.122)
        m.disc(add(c, (0, 0, 0.026)), (0, 0, 1), 0.122, "white", 12, "Emission")
    low, high, half = 0.40, 0.675, 0.90
    zb, ze = nose - 0.06, z + 0.17
    m.pair([(half, low + 0.03, zb), (half, low + 0.03, ze - 0.14), (half, high, ze - 0.14), (half, high, zb)], "paint", OUT)
    m.pair([(half, low + 0.03, ze - 0.14), (0.74, low, ze), (0.74, high, ze), (half, high, ze - 0.14)], "paint", (0.7, 0, 0.7))
    m.face([(-0.74, low, ze), (0.74, low, ze), (0.74, high, ze), (-0.74, high, ze)], "paint", (0, 0, 1))
    m.face([(-half, high, zb), (half, high, zb), (half, high, ze - 0.14), (0.74, high, ze), (-0.74, high, ze), (-half, high, ze - 0.14)], "black", (0, 1, 0))
    m.face([(-half, low + 0.03, zb), (half, low + 0.03, zb), (half, low + 0.03, ze - 0.14), (0.74, low, ze), (-0.74, low, ze), (-half, low + 0.03, ze - 0.14)], "black", (0, -1, 0))
    m.face([(-0.36, low + 0.045, ze + 0.004), (0.36, low + 0.045, ze + 0.004), (0.40, high - 0.05, ze + 0.004), (-0.40, high - 0.05, ze + 0.004)], "black", (0, 0, 1))
    m.pair([(0.46, low + 0.045, ze + 0.004), (0.70, low + 0.06, ze + 0.004), (0.70, high - 0.07, ze + 0.004), (0.48, high - 0.05, ze + 0.004)], "black", (0, 0, 1))
    m.pair([(0.50, 0.555, ze + 0.007), (0.67, 0.555, ze + 0.007), (0.67, 0.585, ze + 0.007), (0.50, 0.585, ze + 0.007)], "white", (0, 0, 1), "Emission")
    m.face([(-0.52, low - 0.035, ze - 0.05), (0.52, low - 0.035, ze - 0.05), (0.60, low + 0.03, ze + 0.008), (-0.60, low + 0.03, ze + 0.008)], "black", (0, -0.4, 1))
    m.face([(-0.52, low - 0.035, ze - 0.05), (0.52, low - 0.035, ze - 0.05), (0.52, low - 0.035, 1.75), (-0.52, low - 0.035, 1.75)], "black", (0, -1, 0))

    # ---- back: spare wheel in its case, low lamps, square bumper
    z = tail_end
    c = (-0.06, 0.985, z)
    m.tube(c, add(c, (0, 0, -0.235)), 0.385, 0.385, "black", 14)
    m.tube(add(c, (0, 0, -0.235)), add(c, (0, 0, -0.262)), 0.385, 0.335, "black", 14)
    m.disc(add(c, (0, 0, -0.262)), (0, 0, -1), 0.335, "paint", 14)
    m.face([(0.705, 0.56, z - 0.003), (0.719, 0.56, z - 0.003), (0.719, BELT, z - 0.003), (0.705, BELT, z - 0.003)], "black", (0, 0, -1))
    m.face([(-0.719, 0.56, z - 0.003), (-0.705, 0.56, z - 0.003), (-0.705, BELT, z - 0.003), (-0.719, BELT, z - 0.003)], "black", (0, 0, -1))
    m.box((0.50, 0.93, z - 0.03), (0.66, 0.97, z), "black", skip="Z")
    low, high, half, ze = 0.42, 0.63, 0.90, z - 0.13
    m.pair([(half, low, tail + 0.10), (half, low, ze + 0.10), (half, high, ze + 0.10), (half, high, tail + 0.10)], "paint", OUT)
    m.pair([(half, low, ze + 0.10), (0.78, low, ze), (0.78, high, ze), (half, high, ze + 0.10)], "paint", (0.7, 0, -0.7))
    m.face([(-0.78, low, ze), (0.78, low, ze), (0.78, high, ze), (-0.78, high, ze)], "paint", (0, 0, -1))
    m.face([(-half, high, tail + 0.10), (half, high, tail + 0.10), (half, high, ze + 0.10), (0.78, high, ze), (-0.78, high, ze), (-half, high, ze + 0.10)], "black", (0, 1, 0))
    m.face([(-half, low, tail + 0.10), (half, low, tail + 0.10), (half, low, ze + 0.10), (0.78, low, ze), (-0.78, low, ze), (-half, low, ze + 0.10)], "black", (0, -1, 0))
    m.face([(-0.42, low + 0.02, ze - 0.004), (0.42, low + 0.02, ze - 0.004), (0.38, high - 0.05, ze - 0.004), (-0.38, high - 0.05, ze - 0.004)], "black", (0, 0, -1))
    m.pair([(0.50, 0.475, ze - 0.004), (0.76, 0.475, ze - 0.004), (0.76, 0.585, ze - 0.004), (0.50, 0.585, ze - 0.004)], "black", (0, 0, -1))
    m.pair([(0.585, 0.487, ze - 0.007), (0.75, 0.487, ze - 0.007), (0.75, 0.573, ze - 0.007), (0.585, 0.573, ze - 0.007)], "white", (0, 0, -1), "Emission")
    m.pair([(0.51, 0.487, ze - 0.007), (0.575, 0.487, ze - 0.007), (0.575, 0.573, ze - 0.007), (0.51, 0.573, ze - 0.007)], "white", (0, 0, -1), "Emission")
    m.box((-0.30, y1 - 0.045, d_top - 0.04), (0.30, y1 - 0.015, d_top + 0.02), "white", "Emission", skip="Z")
    return m


def wheel(side):
    """About as detailed as the other cars' wheels. The Godot game hides these and draws its own."""
    m, w, r = Mesh(), TYRE / 2, RADIUS
    a, b = (-w, 0, 0), (w, 0, 0)
    m.tube(add(a, (0.03, 0, 0)), add(b, (-0.03, 0, 0)), r, r, "black", 14)
    for s, e in ((-1, a), (1, b)):
        m.tube(add(e, (-0.03 * s, 0, 0)), e, r, r - 0.045, "black", 14)
        if s == side:
            m.disc(e, (s, 0, 0), r - 0.045, "black", 14, inner=0.265)
    # A dished rim.
    lip, dish = ring((side * w, 0, 0), (side, 0, 0), 0.265, 14), ring((side * (w - 0.03), 0, 0), (side, 0, 0), 0.235, 14)
    for i in range(14):
        j = (i + 1) % 14
        m.face([lip[i], lip[j], dish[j], dish[i]], "silver", (side, 0, 0))
    m.disc((side * (w - 0.03), 0, 0), (side, 0, 0), 0.235, "silver", 14)
    m.disc((-side * w, 0, 0), (-side, 0, 0), r - 0.045, "black", 14)
    return m


def png(colours):
    raw = b"\0" + b"".join(bytes(c) for c in colours)
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", len(colours), 1, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def write(path):
    blob, views, accessors, meshes, nodes = bytearray(), [], [], [], []

    def view(data, target=None):
        while len(blob) % 4:
            blob.append(0)
        views.append(dict(buffer=0, byteOffset=len(blob), byteLength=len(data), **({"target": target} if target else {})))
        blob.extend(data)
        return len(views) - 1

    def accessor(values, width, kind, code, target, bounds=False):
        flat = [v for row in values for v in row] if width > 1 else values
        a = dict(bufferView=view(struct.pack(f"<{len(flat)}{code}", *flat), target), componentType={"f": 5126, "H": 5123}[code], count=len(values), type=kind)
        if bounds:
            a["min"], a["max"] = [min(v[i] for v in values) for i in range(3)], [max(v[i] for v in values) for i in range(3)]
        accessors.append(a)
        return len(accessors) - 1

    def node(name, mesh, at=(0, 0, 0)):
        primitives = []
        for material, faces in mesh.faces.items():
            position, normal, uv, index = [], [], [], []
            for points, colour in faces:
                n = unit(cross(sub(points[1], points[0]), sub(points[2], points[0])))
                start = len(position)
                position += points
                normal += [n] * len(points)
                uv += [((NAMES.index(colour) + 0.5) / len(NAMES), 0.5)] * len(points)
                for i in range(1, len(points) - 1):
                    index += [start, start + i, start + i + 1]
            if index:
                primitives.append(dict(attributes=dict(POSITION=accessor(position, 3, "VEC3", "f", 34962, True), NORMAL=accessor(normal, 3, "VEC3", "f", 34962),
                                                       TEXCOORD_0=accessor(uv, 2, "VEC2", "f", 34962)), indices=accessor(index, 1, "SCALAR", "H", 34963), material=MATERIALS.index(material)))
        meshes.append(dict(name=name, primitives=primitives))
        nodes.append(dict(name=name, mesh=len(meshes) - 1, translation=list(at)))

    shell = body()
    node("Body", shell)
    for name, side, z in (("FLW", 1, FRONT), ("FRW", -1, FRONT), ("RLW", 1, REAR), ("RRW", -1, REAR)):
        node(name, wheel(side), (side * TRACK / 2, RADIUS, z))
    nodes.append(dict(name="RootNode", children=list(range(5))))
    image = view(png(PALETTE.values()))
    while len(blob) % 4:
        blob.append(0)
    paint = lambda name: dict(name=name, pbrMetallicRoughness=dict(baseColorTexture=dict(index=0), metallicFactor=0, roughnessFactor=0.6))
    doc = dict(asset=dict(version="2.0", generator="tools/models/gwagon.py"), scene=0, scenes=[dict(nodes=[5])], nodes=nodes, meshes=meshes,
               materials=[paint(n) for n in MATERIALS], textures=[dict(source=0, sampler=0)], samplers=[dict(magFilter=9728, minFilter=9728)],
               images=[dict(bufferView=image, mimeType="image/png", name="ColorVar1")], accessors=accessors, bufferViews=views, buffers=[dict(byteLength=len(blob))])
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(text) + 8 + len(blob)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(blob), b"BIN\0") + blob)
    print(f"{path}: body {shell.triangles()} triangles, wheel {wheel(1).triangles()}")


if __name__ == "__main__":
    write(sys.argv[1])
