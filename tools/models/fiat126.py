#!/usr/bin/env python3
"""Builds a low-poly Fiat 126p.

    python3 tools/models/fiat126.py src/assets/lpc_fiat126.glb
"""
import sys
from lowpoly import Mesh, arch, write

WHEELBASE, TRACK, RADIUS, TYRE, RIM = 1.84, 1.172, 0.260, 0.135, 0.165
FRONT, REAR = WHEELBASE / 2, -WHEELBASE / 2
SIDE, SILL, CREASE = 0.688, 0.235, 0.64
INNER = 0.38                        # half width between the wheels


def body():
    m = Mesh()
    X, OUT = SIDE, (1, 0, 0)
    nose, nose_end, tail, tail_end, corner = 1.245, 1.36, -1.485, -1.565, 0.57
    shoulder, waist, cowl = 0.645, 0.86, 0.62       # half width and height of the belt line, foot of the windscreen
    x0, x1, y1, roof = 0.630, 0.525, 1.262, 1.325   # half widths of the cabin at the belt and roof, and their heights
    a_top, d_top = 0.27, -0.93                      # where the roof starts and ends
    # The back is one slope from the roof to the tail, holding the window and the engine cover.
    foot, foot_z, foot_x = 0.70, -1.515, 0.655
    slope = lambda y: d_top + (foot_z - d_top) * (y1 - y) / (y1 - foot)
    def on_slope(x, y, lift=0.0):
        n = (foot_z - d_top, y1 - foot)
        size = (n[0] ** 2 + n[1] ** 2) ** 0.5
        return (x, y - lift * n[0] / size, slope(y) - lift * n[1] / size)
    BACK = (0, 0.7, -0.7)

    # ---- sides, round openings for the wheels, then a crease and a shoulder leaning in
    r = 0.315
    rear, front = arch(REAR, RADIUS, r), arch(FRONT, RADIUS, r)
    edge = [(tail, 0.30), (rear[0][0], SILL)] + rear + [(rear[-1][0], SILL), (front[0][0], SILL)] + front + [(front[-1][0], SILL), (nose, 0.28)]
    for (z0, y0), (z1, y1_) in zip(edge, edge[1:]):
        if z1 - z0 > 1e-6:
            m.pair([(X, y0, z0), (X, y1_, z1), (X, CREASE, z1), (X, CREASE, z0)], "paint", OUT)
    lean = (1, 0.2, 0)
    m.pair([(X, CREASE, nose), (X, CREASE, cowl), (shoulder, waist, cowl), (shoulder, 0.71, nose)], "paint", lean)
    m.pair([(X, CREASE, cowl), (X, CREASE, tail), (foot_x, foot, foot_z), (shoulder, waist, slope(waist)), (shoulder, waist, cowl)], "paint", lean)
    for points, axle in ((rear, REAR), (front, FRONT)):
        for (z0, y0), (z1, y1_) in zip(points, points[1:]):
            m.pair([(X, y0, z0), (X, y1_, z1), (INNER, y1_, z1), (INNER, y0, z0)], "black", (0, RADIUS - (y0 + y1_) / 2, axle - (z0 + z1) / 2))
        m.pair([(INNER, y, z) for z, y in points], "black", OUT)
        # A thin lip round each opening.
        lip = arch(axle, RADIUS, r + 0.028)
        for (a, b), (c, d) in zip(zip(points, points[1:]), zip(lip, lip[1:])):
            m.pair([(X + 0.006, a[1], a[0]), (X + 0.006, b[1], b[0]), (X + 0.001, d[1], d[0]), (X + 0.001, c[1], c[0])], "paint", OUT)
    # The dark strip along the sills.
    m.pair([(X + 0.004, SILL, REAR + r + 0.03), (X + 0.004, SILL, FRONT - r - 0.03), (X + 0.004, 0.315, FRONT - r - 0.03), (X + 0.004, 0.315, REAR + r + 0.03)], "black", OUT)
    m.box((-X + 0.03, 0.17, rear[-1][0] + 0.01), (X - 0.03, 0.25, front[0][0] - 0.01), "black", skip="Y")
    m.box((-INNER, 0.17, tail + 0.05), (INNER, 0.30, nose - 0.03), "black", skip="Y")

    # ---- nose: a plain face, cut-off corners, and a bonnet whose edge wraps round the front
    lid_z = nose_end - 0.04
    m.pair([(X, 0.28, nose), (corner, 0.28, nose_end), (corner, CREASE, nose_end), (X, CREASE, nose)], "paint", (0.7, 0, 0.7))
    m.pair([(X, CREASE, nose), (corner, CREASE, nose_end), (corner - 0.02, 0.71, lid_z), (shoulder, 0.71, nose)], "paint", (0.7, 0.4, 0.7))
    m.face([(-corner, 0.28, nose_end), (corner, 0.28, nose_end), (corner, CREASE, nose_end), (-corner, CREASE, nose_end)], "paint", (0, 0, 1))
    m.face([(-corner, CREASE, nose_end), (corner, CREASE, nose_end), (corner - 0.02, 0.71, lid_z), (-corner + 0.02, 0.71, lid_z)], "paint", (0, 0.5, 1))
    m.face([(-corner, 0.28, nose_end), (corner, 0.28, nose_end), (X, 0.28, nose), (-X, 0.28, nose)], "black", (0, -1, 0))
    m.face([(-shoulder, waist, cowl), (shoulder, waist, cowl), (shoulder, 0.71, nose), (corner - 0.02, 0.71, lid_z), (-corner + 0.02, 0.71, lid_z), (-shoulder, 0.71, nose)], "paint", (0, 1, 0.2))
    seam = 0.005
    m.face([(-corner, CREASE - seam, nose_end + 0.003), (corner, CREASE - seam, nose_end + 0.003), (corner, CREASE + seam, nose_end + 0.003), (-corner, CREASE + seam, nose_end + 0.003)], "black", (0, 0, 1))
    m.pair([(corner, CREASE - seam, nose_end + 0.003), (X + 0.003, CREASE - seam, nose), (X + 0.003, CREASE + seam, nose), (corner, CREASE + seam, nose_end + 0.003)], "black", (0.7, 0, 0.7))
    m.pair([(X + 0.003, CREASE - seam, nose), (X + 0.003, CREASE - seam, cowl - 0.02), (X + 0.003, CREASE + seam, cowl - 0.02), (X + 0.003, CREASE + seam, nose)], "black", OUT)
    top = lambda z: waist + (0.71 - waist) * (z - cowl) / (nose - cowl) + 0.004
    m.face([(-0.42, top(cowl + 0.06), cowl + 0.06), (0.42, top(cowl + 0.06), cowl + 0.06), (0.42, top(cowl + 0.01), cowl + 0.01), (-0.42, top(cowl + 0.01), cowl + 0.01)], "black", (0, 1, 0.2))

    # ---- back: the slope, then a short upright tail with cut-off corners
    m.face([(-x1, y1, d_top), (x1, y1, d_top), (x0, waist, slope(waist)), (shoulder, waist, slope(waist)), (foot_x, foot, foot_z),
            (-foot_x, foot, foot_z), (-shoulder, waist, slope(waist)), (-x0, waist, slope(waist))], "paint", BACK)
    edge_y = foot - 0.025
    m.face([(-foot_x, foot, foot_z), (foot_x, foot, foot_z), (corner, edge_y, tail_end), (-corner, edge_y, tail_end)], "paint", (0, 0.7, -0.7))
    m.face([(-corner, 0.30, tail_end), (corner, 0.30, tail_end), (corner, edge_y, tail_end), (-corner, edge_y, tail_end)], "paint", (0, 0, -1))
    m.pair([(X, 0.30, tail), (corner, 0.30, tail_end), (corner, edge_y, tail_end), (X, CREASE, tail)], "paint", (0.7, 0, -0.7))
    m.pair([(X, CREASE, tail), (corner, edge_y, tail_end), (foot_x, foot, foot_z)], "paint", (0.7, 0.5, -0.7))
    m.face([(-corner, 0.30, tail_end), (corner, 0.30, tail_end), (X, 0.30, tail), (-X, 0.30, tail)], "black", (0, -1, 0))

    # ---- cabin
    def on_side(z, t):
        return (x0 + (x1 - x0) * t, waist + (y1 - waist) * t, z)
    m.pair([on_side(cowl, 0), on_side(slope(waist), 0), on_side(d_top, 1), on_side(a_top, 1)], "paint", OUT)
    m.pair([(shoulder, waist, cowl), (shoulder, waist, slope(waist)), (x0, waist, slope(waist)), (x0, waist, cowl)], "paint", (0, 1, 0))
    m.face([(-x0, waist, cowl), (x0, waist, cowl), (x1, y1, a_top), (-x1, y1, a_top)], "paint", (0, 0.5, 1))
    e, f, b = 0.085, a_top - 0.17, d_top + 0.16
    m.face([(-x1 + e, roof, f), (x1 - e, roof, f), (x1 - e, roof - 0.008, b), (-x1 + e, roof - 0.008, b)], "paint", (0, 1, 0))
    m.pair([(x1, y1, a_top), (x1, y1, d_top), (x1 - e, roof - 0.008, b), (x1 - e, roof, f)], "paint", (0.7, 0.7, 0))
    m.face([(-x1, y1, a_top), (x1, y1, a_top), (x1 - e, roof, f), (-x1 + e, roof, f)], "paint", (0, 1, 0.4))
    m.face([(-x1, y1, d_top), (x1, y1, d_top), (x1 - e, roof - 0.008, b), (-x1 + e, roof - 0.008, b)], "paint", (0, 1, -0.4))

    # ---- glass, a hair outside the panels, in black surrounds
    layers = ((0.016, 0.004, "black", "Material"), (0, 0.008, "glass", "Windows"))
    tall = y1 - waist
    def window(z00, z01, z10, z11, low, high):
        for grow, lift, colour, material in layers:
            t0, t1 = low - grow / tall, high + grow / tall
            p = [on_side(z00 + grow, t0), on_side(z01 - grow, t0), on_side(z11 - grow, t1), on_side(z10 + grow, t1)]
            m.pair([(x + lift, y, z) for x, y, z in p], colour, OUT, material)
    window(0.485, -0.345, 0.225, -0.345, 0.07, 0.91)    # door
    window(-0.425, -1.045, -0.425, -0.865, 0.07, 0.91)  # back seat
    for grow, lift, colour, material in layers:
        t0, t1 = 0.08 - grow / tall, 0.93 + grow / tall
        at = lambda t: (waist + tall * t + lift, cowl + (a_top - cowl) * t + lift)
        (low, zl), (high, zh) = at(t0), at(t1)
        m.face([(-0.565 - grow, low, zl), (0.565 + grow, low, zl), (0.480 + grow, high, zh), (-0.480 - grow, high, zh)], colour, (0, 0.5, 1), material)
        low, high = 0.945 - grow, 1.225 + grow
        m.face([on_slope(-0.520 - grow, low, lift), on_slope(0.520 + grow, low, lift), on_slope(0.455 + grow, high, lift), on_slope(-0.455 - grow, high, lift)], colour, BACK, material)

    # ---- the engine's air: louvres behind the side windows, and two panels in its cover
    out = lambda y: X - (y - CREASE) / (waist - CREASE) * (X - shoulder) + 0.004
    m.pair([(out(0.745), 0.745, -1.075), (out(0.745), 0.745, -1.285), (out(0.825), 0.825, -1.225), (out(0.825), 0.825, -1.045)], "black", OUT)
    for i in range(4):
        y = 0.795 + i * 0.026
        m.pair([on_slope(0.11, y, 0.004), on_slope(0.35, y, 0.004), on_slope(0.35, y + 0.013, 0.004), on_slope(0.11, y + 0.013, 0.004)], "black", BACK)
    m.pair([on_slope(0.445, foot, 0.003), on_slope(0.457, foot, 0.003), on_slope(0.440, 0.915, 0.003), on_slope(0.428, 0.915, 0.003)], "black", BACK)
    m.face([on_slope(-0.440, 0.905, 0.003), on_slope(0.440, 0.905, 0.003), on_slope(0.440, 0.914, 0.003), on_slope(-0.440, 0.914, 0.003)], "black", BACK)

    # ---- doors, handles, mirrors
    for z in (0.585, -0.385):
        m.pair([(X + 0.003, SILL + 0.03, z - 0.006), (X + 0.003, SILL + 0.03, z + 0.006), (X + 0.003, CREASE, z + 0.006), (X + 0.003, CREASE, z - 0.006)], "black", OUT)
        m.pair([(X + 0.003, CREASE, z - 0.006), (X + 0.003, CREASE, z + 0.006), (shoulder + 0.003, waist, z + 0.006), (shoulder + 0.003, waist, z - 0.006)], "black", OUT)
    m.box((X - 0.04, 0.735, -0.33), (X + 0.008, 0.765, -0.21), "black", mirror=True, skip="x")
    m.box((x0 - 0.01, 0.885, 0.40), (x0 + 0.05, 0.91, 0.44), "black", mirror=True, skip="x")
    m.box((x0 + 0.03, 0.89, 0.385), (x0 + 0.145, 0.985, 0.44), "black", taper=0.010, mirror=True)
    m.pair([(x0 + 0.045, 0.902, 0.382), (x0 + 0.13, 0.902, 0.382), (x0 + 0.122, 0.973, 0.392), (x0 + 0.053, 0.973, 0.392)], "silver", (0, 0, -1))

    # ---- face: two square lamps and no grille, because the engine is in the back
    z = nose_end
    m.box((0.385, 0.470, z - 0.02), (0.568, 0.628, z + 0.018), "black", taper=0.006, mirror=True, skip="z")
    m.pair([(0.403, 0.488, z + 0.022), (0.550, 0.488, z + 0.022), (0.550, 0.610, z + 0.022), (0.403, 0.610, z + 0.022)], "white", (0, 0, 1), "Emission")
    m.pair([(0.430, 0.418, z + 0.004), (0.555, 0.418, z + 0.004), (0.555, 0.452, z + 0.004), (0.430, 0.452, z + 0.004)], "white", (0, 0, 1), "Emission")
    def bumper(z, out, half, low, high):
        inner, outer = z + 0.005 * out, z + 0.060 * out
        side = z - 0.16 * out
        for y, up in ((high, 1), (low, -1)):
            m.face([(-half, y, outer), (half, y, outer), (half, y, inner), (-half, y, inner)], "black", (0, up, 0))
            m.pair([(half, y, outer), (X + 0.02, y, z - 0.07 * out), (X + 0.02, y, side), (X, y, side), (half, y, inner)], "black", (0, up, 0))
        m.face([(-half, low, outer), (half, low, outer), (half, high, outer), (-half, high, outer)], "black", (0, 0, out))
        m.pair([(half, low, outer), (X + 0.02, low, z - 0.07 * out), (X + 0.02, high, z - 0.07 * out), (half, high, outer)], "black", (0.7, 0, 0.7 * out))
        m.pair([(X + 0.02, low, z - 0.07 * out), (X + 0.02, low, side), (X + 0.02, high, side), (X + 0.02, high, z - 0.07 * out)], "black", OUT)
    bumper(nose_end, 1, 0.56, 0.295, 0.395)

    # ---- tail: upright lamps at the corners, number plate, one small exhaust
    z = tail_end
    bumper(tail_end, -1, 0.56, 0.315, 0.415)
    m.pair([(0.445, 0.415, z - 0.003), (0.457, 0.415, z - 0.003), (0.457, edge_y, z - 0.003), (0.445, edge_y, z - 0.003)], "black", (0, 0, -1))
    m.face([(-0.24, 0.455, z - 0.004), (0.24, 0.455, z - 0.004), (0.24, 0.565, z - 0.004), (-0.24, 0.565, z - 0.004)], "black", (0, 0, -1))
    m.box((0.468, 0.440, z - 0.018), (0.568, 0.655, z + 0.02), "black", taper=0.006, mirror=True, skip="Z")
    m.pair([(0.482, 0.455, z - 0.022), (0.554, 0.455, z - 0.022), (0.554, 0.640, z - 0.022), (0.482, 0.640, z - 0.022)], "white", (0, 0, -1), "Emission")
    m.tube((-0.30, 0.235, tail + 0.05), (-0.30, 0.235, z - 0.05), 0.022, 0.022, "silver", 6)
    m.disc((-0.30, 0.235, z - 0.051), (0, 0, -1), 0.016, "black", 6)
    return m


if __name__ == "__main__":
    write(sys.argv[1], "tools/models/fiat126.py", body(), (222, 168, 24), WHEELBASE, TRACK, RADIUS, TYRE, RIM)
