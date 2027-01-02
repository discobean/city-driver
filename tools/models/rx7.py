#!/usr/bin/env python3
"""Builds a low-poly first-generation Mazda RX-7 (Series 3), with its headlamps down.

    python3 tools/models/rx7.py src/assets/lpc_rx7.glb

Heights and lengths are measured from a side view of the real car, using its wheelbase as the scale.
"""
import sys
from lowpoly import Mesh, arch, write

WHEELBASE, TRACK, RADIUS, TYRE, RIM = 2.42, 1.41, 0.301, 0.205, 0.178
FRONT, REAR = WHEELBASE / 2, -WHEELBASE / 2
SIDE, SILL = 0.835, 0.20
INNER = 0.50                        # half width between the wheels
LOW, HIGH = 0.432, 0.492            # the black strip that runs right round the car
OUT, UP, AHEAD, BACK = (1, 0, 0), (0, 1, 0), (0, 0, 1), (0, 0, -1)


def along(points, z):
    """Height of a line given as (z, y) points from front to back."""
    for (z0, y0), (z1, y1) in zip(points, points[1:]):
        if z >= z1:
            return y0 + (y1 - y0) * (z0 - z) / (z0 - z1)
    return points[-1][1]


def body():
    m = Mesh()
    nose_z, tail_z = 1.72, -1.83                     # where the sides end and the rounded ends begin
    lip_z, lip_y = 2.02, 0.535                       # front edge of the bonnet
    cowl, foot, belt = 0.46, -1.78, 0.868            # feet of the windscreen and the back window, and the belt line
    a_top, d_top, roof = -0.04, -0.97, 1.200         # where the roof starts and ends, and the height of its edges
    x0, x1, shoulder = 0.715, 0.555, 0.762           # half widths of the cabin at belt and roof, and of the body at the belt
    flat, crown = 0.50, 0.018                        # the bonnet is highest in the middle
    crease = [(nose_z, 0.600), (1.50, 0.655), (1.0, 0.690), (-1.50, 0.690), (tail_z, 0.670)]
    top = [(nose_z, 0.645), (1.50, 0.728), (1.25, 0.785), (0.90, 0.832), (cowl, belt), (-1.50, belt), (foot, 0.850), (tail_z, 0.835)]
    c, e = (lambda z: along(crease, z)), (lambda z: along(top, z))

    # ---- sides: round wheel openings with a flare, a crease, and a shoulder leaning well in
    r = 0.345
    rear, front = arch(REAR, RADIUS, r, 10), arch(FRONT, RADIUS, r, 10)
    bottom = [(tail_z, 0.27), (rear[0][0], SILL + 0.03)] + rear + [(rear[-1][0], SILL), (front[0][0], SILL)] + front + [(front[-1][0], 0.19), (nose_z, 0.21)]
    for (z0, y0), (z1, y1) in zip(bottom, bottom[1:]):
        if z1 - z0 > 1e-6:
            m.pair([(SIDE, y0, z0), (SIDE, y1, z1), (SIDE, c(z1), z1), (SIDE, c(z0), z0)], "paint", OUT)
    stations = sorted({z for z, _ in crease + top}, reverse=True)
    for z0, z1 in zip(stations, stations[1:]):
        m.pair([(SIDE, c(z0), z0), (SIDE, c(z1), z1), (shoulder, e(z1), z1), (shoulder, e(z0), z0)], "paint", (1, 0.4, 0))
    for points, axle in ((rear, REAR), (front, FRONT)):
        for (z0, y0), (z1, y1) in zip(points, points[1:]):
            m.pair([(SIDE, y0, z0), (SIDE, y1, z1), (INNER, y1, z1), (INNER, y0, z0)], "black", (0, RADIUS - (y0 + y1) / 2, axle - (z0 + z1) / 2))
        m.pair([(INNER, y, z) for z, y in points], "black", OUT)
        wide = arch(axle, RADIUS, r + 0.050, 10)
        for (a, b), (g, h) in zip(zip(points, points[1:]), zip(wide, wide[1:])):
            m.pair([(SIDE + 0.020, a[1], a[0]), (SIDE + 0.020, b[1], b[0]), (SIDE - 0.002, h[1], h[0]), (SIDE - 0.002, g[1], g[0])], "paint", OUT)
            m.pair([(SIDE + 0.020, a[1], a[0]), (SIDE + 0.020, b[1], b[0]), (SIDE, b[1], b[0]), (SIDE, a[1], a[0])], "black", (0, RADIUS - a[1], axle - a[0]))
    m.box((-SIDE + 0.05, 0.145, rear[-1][0] + 0.01), (SIDE - 0.05, 0.21, front[0][0] - 0.01), "black", skip="Y")
    m.box((-INNER, 0.15, tail_z), (INNER, 0.28, nose_z), "black", skip="Y")
    half = ((r + 0.05) ** 2 - ((LOW + HIGH) / 2 - RADIUS) ** 2) ** 0.5
    for z0, z1 in ((REAR + half, FRONT - half), (FRONT + half, nose_z), (tail_z, REAR - half)):
        m.pair([(SIDE + 0.010, LOW, z0), (SIDE + 0.010, LOW, z1), (SIDE + 0.010, HIGH, z1), (SIDE + 0.010, HIGH, z0)], "black", OUT)
    # Doors, their back edge leaning, and a fold above the sills.
    for low, mid, high in ((0.475, 0.50, 0.51), (-0.645, -0.70, -0.72)):
        m.pair([(SIDE + 0.003, 0.27, low - 0.005), (SIDE + 0.003, 0.27, low + 0.005), (SIDE + 0.003, c(mid), mid + 0.005), (SIDE + 0.003, c(mid), mid - 0.005)], "black", OUT)
        m.pair([(SIDE + 0.003, c(mid), mid - 0.005), (SIDE + 0.003, c(mid), mid + 0.005), (shoulder + 0.003, belt, high + 0.005), (shoulder + 0.003, belt, high - 0.005)], "black", OUT)
    m.pair([(SIDE + 0.003, 0.266, -0.80), (SIDE + 0.003, 0.266, 0.80), (SIDE + 0.003, 0.274, 0.80), (SIDE + 0.003, 0.274, -0.80)], "black", OUT)
    m.box((0.785, 0.745, -0.62), (0.820, 0.775, -0.49), "black", mirror=True, skip="x")

    # ---- rounded ends. Each row is (height, half width and z of the flat middle, of the corner, height where it meets the side)
    def wrap(rows, side_z, out):
        def row(y, a, za, b, zb, side_y):
            return [(a, y, za), (b, y, zb), (SIDE, side_y, side_z)]
        rows = [(row(*q[:6]), q[6]) for q in rows]
        for (p, _), (q, colour) in zip(rows, rows[1:]):
            tilt = q[0][2] - p[0][2]
            way = (0, -tilt * out, abs(q[0][1] - p[0][1]) * 1.0)
            m.face([(-p[0][0], *p[0][1:]), p[0], q[0], (-q[0][0], *q[0][1:])], colour, (0, way[1], way[2] * out))
            m.pair([p[0], p[1], q[1], q[0]], colour, (0.4, way[1], way[2] * out))
            m.pair([p[1], p[2], q[2], q[1]], colour, (0.8, way[1], way[2] * out * 0.6))
        return [p for p, _ in rows]
    nose = wrap([(0.19, 0.50, 1.84, 0.70, 1.80, 0.21, ""), (0.285, 0.52, 1.99, 0.74, 1.93, 0.285, "paint"), (LOW, 0.55, 2.06, 0.765, 1.99, LOW, "paint"),
                 (HIGH, 0.55, 2.065, 0.765, 1.995, HIGH, "black"), (lip_y, 0.53, lip_z, 0.735, 1.945, 0.600, "paint")], nose_z, 1)
    m.face([(-0.50, 0.19, 1.84), (0.50, 0.19, 1.84), (0.70, 0.19, 1.80), (SIDE, 0.21, nose_z), (-SIDE, 0.21, nose_z), (-0.70, 0.19, 1.80)], "black", (0, -1, 0))
    tail = wrap([(0.27, 0.56, -1.98, 0.74, -1.93, 0.27, ""), (0.385, 0.58, -2.185, 0.775, -2.115, 0.385, "paint"), (LOW, 0.58, -2.20, 0.780, -2.13, LOW, "paint"),
                 (HIGH, 0.58, -2.205, 0.780, -2.135, HIGH, "black"), (0.545, 0.58, -2.185, 0.775, -2.115, 0.545, "paint"), (0.555, 0.58, -2.095, 0.765, -2.035, 0.555, "paint")], tail_z, -1)
    m.face([(-0.56, 0.27, -1.98), (0.56, 0.27, -1.98), (0.74, 0.27, -1.93), (SIDE, 0.27, tail_z), (-SIDE, 0.27, tail_z), (-0.74, 0.27, -1.93)], "black", (0, -1, 0))

    # ---- bonnet: a low nose that climbs quickly over the wheels, then flattens
    def over(x, z):
        """Height of the bonnet."""
        x = abs(x)
        if z <= nose_z:
            return e(z) + crown * (1 - min(1, max(0, (x - flat) / (shoulder - flat))))
        # On the nose, the flat triangle that the point is over.
        inner, outer, (a, b) = (flat, e(nose_z) + crown, nose_z), (shoulder, e(nose_z), nose_z), nose[-1][:2]
        for p, q, t in ((inner, outer, a), (outer, b, a), ((0, *inner[1:]), inner, a), ((0, *inner[1:]), a, (0, *a[1:]))):
            size = (q[0] - p[0]) * (t[2] - p[2]) - (t[0] - p[0]) * (q[2] - p[2])
            u = ((x - p[0]) * (t[2] - p[2]) - (t[0] - p[0]) * (z - p[2])) / size
            v = ((q[0] - p[0]) * (z - p[2]) - (x - p[0]) * (q[2] - p[2])) / size
            if min(u, v, 1 - u - v) > -1e-6:
                return p[1] + u * (q[1] - p[1]) + v * (t[1] - p[1])
        raise ValueError(f"({x}, {z}) is off the nose")
    zs = [z for z in stations if z >= cowl]
    for z0, z1 in zip(zs, zs[1:]):
        m.face([(-flat, over(0, z0), z0), (flat, over(0, z0), z0), (flat, over(0, z1), z1), (-flat, over(0, z1), z1)], "paint", UP)
        m.pair([(flat, over(0, z0), z0), (shoulder, e(z0), z0), (shoulder, e(z1), z1), (flat, over(0, z1), z1)], "paint", UP)
    a, b = nose[-1][0], nose[-1][1]
    m.face([(-flat, over(0, nose_z), nose_z), (flat, over(0, nose_z), nose_z), a, (-a[0], *a[1:])], "paint", (0, 1, 0.4))
    m.pair([(flat, over(0, nose_z), nose_z), (shoulder, e(nose_z), nose_z), a], "paint", (0, 1, 0.4))
    m.pair([(shoulder, e(nose_z), nose_z), b, a], "paint", (0.2, 1, 0.4))
    m.pair([(shoulder, e(nose_z), nose_z), (SIDE, 0.600, nose_z), b], "paint", (0.7, 0.6, 0.4))
    def line(p, q, wide=0.005, mirror=True):
        """A shut line on the bonnet."""
        (xa, za), (xb, zb) = p, q
        cuts = [i / 12 for i in range(13)] + [(z - za) / (zb - za) for z in zs if zb != za and 0 < (z - za) / (zb - za) < 1]
        cuts = sorted(cuts)
        d = (wide, 0) if abs(za - zb) > abs(xa - xb) else (0, wide)
        at = lambda t, s: (xa + (xb - xa) * t + s * d[0], over(xa + (xb - xa) * t, za + (zb - za) * t + s * d[1]) + 0.005, za + (zb - za) * t + s * d[1])
        for t0, t1 in zip(cuts, cuts[1:]):
            (m.pair if mirror else m.face)([at(t0, -1), at(t0, 1), at(t1, 1), at(t1, -1)], "black", UP)
    # The lids are square across the car at both ends. The bonnet stops a little ahead of their back edge.
    for p, q in (((0.425, 1.45), (0.690, 1.45)), ((0.690, 1.45), (0.700, 1.87)), ((0.700, 1.87), (0.445, 1.87)), ((0.445, 1.87), (0.425, 1.45)), ((0.690, 1.45), (0.680, 0.58))):
        line(p, q)
    line((-0.428, 1.52), (0.428, 1.52), mirror=False)
    m.face([(-0.58, over(0, 0.62) + 0.005, 0.62), (0.58, over(0, 0.62) + 0.005, 0.62), (0.62, over(0, 0.52) + 0.005, 0.52), (-0.62, over(0, 0.52) + 0.005, 0.52)], "black", UP)   # wipers

    # ---- lamps in the front bumper strip, and a number plate
    z = 2.069
    m.pair([(0.335, LOW + 0.004, z), (0.395, LOW + 0.004, z), (0.395, HIGH - 0.004, z), (0.335, HIGH - 0.004, z)], "white", AHEAD, "Emission")
    m.pair([(0.395, LOW + 0.004, z), (0.535, LOW + 0.004, z), (0.535, HIGH - 0.004, z), (0.395, HIGH - 0.004, z)], "amber", AHEAD)
    m.face([(-0.19, 0.345, 2.062), (0.19, 0.345, 2.062), (0.19, 0.455, 2.076), (-0.19, 0.455, 2.076)], "silver", AHEAD)
    for s0, s1, y0, y1, colour in ((1.665, 1.715, LOW + 0.008, HIGH - 0.008, "amber"),):
        m.pair([(SIDE + 0.014, y0, s0), (SIDE + 0.014, y0, s1), (SIDE + 0.014, y1, s1), (SIDE + 0.014, y1, s0)], colour, OUT)

    # ---- tail: an upright panel under the hatch, a dark lamp each side of the number plate
    low_row, deck = tail[-1], 0.800
    up = [(0.58, deck, -2.030), (0.745, deck, -1.975)]
    m.face([(-0.58, 0.555, -2.095), (0.58, 0.555, -2.095), up[0], (-0.58, deck, -2.030)], "paint", BACK)
    m.pair([low_row[0], low_row[1], up[1], up[0]], "paint", (0.3, 0, -1))
    m.pair([low_row[1], low_row[2], (SIDE, c(tail_z), tail_z), up[1]], "paint", (0.8, 0, -0.5))
    m.pair([(SIDE, c(tail_z), tail_z), (shoulder, e(tail_z), tail_z), up[1]], "paint", (0.8, 0.4, -0.5))
    def on_tail(t, y, lift):
        """A point on the back panel: t runs 0 to 1 over the middle, to 2 over the corner, to 3 round to the side."""
        k = (y - 0.555) / (deck - 0.555)
        points = [[(0, -2.095), (0, -2.030)], [(0.58, -2.095), (0.58, -2.030)], [(0.765, -2.035), (0.745, -1.975)], [(SIDE, tail_z), (SIDE, tail_z)]]
        i = min(2, int(t))
        at = lambda q: [u + (v - u) * k for u, v in zip(*q)]
        (xa, za), (xb, zb) = at(points[i]), at(points[i + 1])
        f = t - i
        side = [0, 0.3, 1.0][i]
        return (xa + (xb - xa) * f + lift * side, y, za + (zb - za) * f - lift * (1 - 0.5 * side))
    def patch(spans, y0, y1, lift, colour, material="Material"):
        for t0, t1 in spans:
            m.pair([on_tail(t0, y0, lift), on_tail(t1, y0, lift), on_tail(t1, y1, lift), on_tail(t0, y1, lift)], colour, [(0, 0, -1), (0.3, 0, -1), (0.8, 0, -0.5)][min(2, int(t0))], material)
    patch(((0.50, 1), (1, 2), (2, 2.55)), 0.572, 0.712, 0.005, "black")
    patch(((0.72, 1), (1, 1.95), (2.05, 2.48)), 0.588, 0.696, 0.009, "lamp", "Emission")
    patch(((0.545, 0.70),), 0.588, 0.696, 0.009, "white")
    patch(((0.80, 0.95),), 0.615, 0.669, 0.012, "red")
    m.face([(-0.19, 0.575, -2.096), (0.19, 0.575, -2.096), (0.19, 0.690, -2.066), (-0.19, 0.690, -2.066)], "silver", BACK)
    # The deck behind the hatch, and a thin spoiler that kicks up at its back edge.
    m.face([(-shoulder, e(foot), foot), (shoulder, e(foot), foot), (shoulder, e(tail_z), tail_z), up[1], up[0], (-0.58, deck, -2.030), (-0.745, deck, -1.975), (-shoulder, e(tail_z), tail_z)], "paint", UP)
    edge, tip = (-1.80, 0.852), (-2.085, 0.885)
    m.face([(-0.74, edge[1], edge[0]), (0.74, edge[1], edge[0]), (0.735, tip[1], tip[0] + 0.05), (0.60, tip[1], tip[0]), (-0.60, tip[1], tip[0]), (-0.735, tip[1], tip[0] + 0.05)], "black", UP)
    m.face([(-0.60, tip[1], tip[0]), (0.60, tip[1], tip[0]), (0.57, 0.80, -2.015), (-0.57, 0.80, -2.015)], "black", (0, -0.5, -1))
    m.pair([(0.60, tip[1], tip[0]), (0.735, tip[1], tip[0] + 0.05), (0.735, 0.80, -1.965), (0.57, 0.80, -2.015)], "black", (0.3, -0.5, -1))
    m.pair([(0.74, edge[1], edge[0]), (0.735, tip[1], tip[0] + 0.05), (0.745, 0.80, -1.965), (0.770, 0.820, -1.80), (0.768, 0.845, -1.47)], "black", OUT)
    m.tube((-0.52, 0.225, -1.90), (-0.52, 0.225, -2.17), 0.036, 0.036, "silver", 8)
    m.disc((-0.52, 0.225, -2.171), BACK, 0.028, "black", 8)

    # ---- cabin: a short roof, a broad painted pillar behind the door, then glass
    tall = roof - belt
    side = lambda z, t, lift=0.0: (x0 + (x1 - x0) * t + lift, belt + tall * t, z)
    m.pair([side(cowl, 0), side(foot, 0), side(d_top, 1), side(a_top, 1)], "paint", OUT)
    m.pair([(shoulder, belt, cowl), (shoulder, belt, -1.50), (shoulder, e(foot), foot), (x0, belt, foot), (x0, belt, cowl)], "paint", UP)
    m.face([(-x0, belt, cowl), (x0, belt, cowl), (x1, roof, a_top), (-x1, roof, a_top)], "black", (0, 0.5, 1))
    m.face([(-x0, belt, foot), (x0, belt, foot), (x1, roof, d_top), (-x1, roof, d_top)], "black", (0, 0.9, -0.5))
    m.face([(-shoulder, e(foot), foot), (shoulder, e(foot), foot), (x0, belt, foot), (-x0, belt, foot)], "black", BACK)
    i, f, b_, peak = 0.11, a_top - 0.20, d_top + 0.22, 1.258
    m.face([(-x1 + i, peak, f), (x1 - i, peak, f), (x1 - i, peak - 0.008, b_), (-x1 + i, peak - 0.008, b_)], "paint", UP)
    m.pair([(x1, roof, a_top), (x1, roof, d_top), (x1 - i, peak - 0.008, b_), (x1 - i, peak, f)], "paint", (0.5, 0.9, 0))
    m.face([(-x1, roof, a_top), (x1, roof, a_top), (x1 - i, peak, f), (-x1 + i, peak, f)], "paint", (0, 1, 0.3))
    m.face([(-x1, roof, d_top), (x1, roof, d_top), (x1 - i, peak - 0.008, b_), (-x1 + i, peak - 0.008, b_)], "paint", (0, 1, -0.3))

    # ---- glass in black surrounds
    for grow, lift, colour, material in ((0.018, 0.004, "black", "Material"), (0, 0.008, "glass", "Windows")):
        g, t0, t1 = grow * 1.5, 0.045 - grow / tall, 0.90 + grow / tall
        pane = lambda a, b, c_, d: m.pair([side(a, t0, lift), side(b, t0, lift), side(c_, t1, lift), side(d, t1, lift)], colour, OUT, material)
        pane(0.335 + g, -0.690 - grow, -0.755 - grow, -0.060 + g)                   # door
        pane(-1.060 + grow, -1.600 - 2 * g, -1.055 - grow, -1.030 + grow)           # the small one behind the pillar
        def across(z_low, z_high, half_low, half_high, lo, hi, out):
            p = lambda s, t, x: (s * x, belt + tall * t + lift, z_low + (z_high - z_low) * t + lift * out[2])
            m.face([p(-1, lo, half_low), p(1, lo, half_low), p(1, hi, half_high), p(-1, hi, half_high)], colour, out, material)
        if colour == "glass":
            across(cowl, a_top, 0.665, 0.515, 0.05, 0.95, (0, 0.5, 1))
            across(foot, d_top, 0.690, 0.535, 0.03, 0.97, (0, 0.9, -1))
    # Black mirrors on the doors.
    m.box((0.70, 0.875, 0.20), (0.79, 0.905, 0.26), "black", mirror=True, skip="x")
    m.box((0.765, 0.885, 0.17), (0.915, 0.985, 0.265), "black", taper=0.016, mirror=True)
    m.pair([(0.785, 0.900, 0.167), (0.895, 0.900, 0.167), (0.882, 0.970, 0.182), (0.798, 0.970, 0.182)], "glass", BACK)
    return m


if __name__ == "__main__":
    write(sys.argv[1], "tools/models/rx7.py", body(), (146, 151, 159), WHEELBASE, TRACK, RADIUS, TYRE, RIM)
