#!/usr/bin/env python3
"""Builds a low-poly Jeep Wrangler Rubicon 392 on 35 inch tyres.

    python3 tools/models/wrangler.py src/assets/lpc_wrangler.glb
"""
import sys
from lowpoly import Mesh, add, ring, write

WHEELBASE, TRACK, RADIUS, TYRE, RIM = 3.008, 1.636, 0.436, 0.315, 0.245
FRONT, REAR = WHEELBASE / 2, -WHEELBASE / 2
SIDE, FLARE = 0.80, 0.97            # half widths of the body and over the arches
SILL, BELT, ROOF = 0.58, 1.22, 1.89
INNER = 0.42                        # half width between the wheels, clear of the front ones on full lock


def body():
    m = Mesh()
    X, OUT = SIDE, (1, 0, 0)
    tail, front, cowl, nose = -2.24, 0.92, 0.72, 1.90   # tailgate, end of the tub, foot of the windscreen, grille
    crease = 1.03

    # ---- tub sides, cut square over the back wheels
    opening = [(REAR - 0.60, 0.60), (REAR - 0.42, 0.98), (REAR + 0.42, 0.98), (REAR + 0.60, SILL)]
    edge = [(tail, 0.64), (opening[0][0], 0.60)] + opening[1:] + [(front, SILL)]
    for (z0, y0), (z1, y1) in zip(edge, edge[1:]):
        m.pair([(X, y0, z0), (X, y1, z1), (X, crease, z1), (X, crease, z0)], "paint", OUT)
    m.pair([(X, crease, tail), (X, crease, front), (X, BELT, front), (X, BELT, tail)], "paint", OUT)
    m.pair([(INNER, SILL, front), (X, SILL, front), (X, BELT, front), (INNER, BELT, front)], "paint", (0, 0, 1))
    m.face([(-X, 0.64, tail), (X, 0.64, tail), (X, BELT, tail), (-X, BELT, tail)], "paint", (0, 0, -1))
    # Wheel wells and floor.
    for (z0, y0), (z1, y1), out in zip(opening, opening[1:], ((0, 0, 1), (0, -1, 0), (0, 0, -1))):
        m.pair([(X, y0, z0), (X, y1, z1), (INNER, y1, z1), (INNER, y0, z0)], "black", out)
    m.pair([(INNER, y, z) for z, y in opening], "black", OUT)
    m.box((-INNER, 0.56, tail + 0.03), (INNER, 0.66, nose), "black", skip="Y")
    m.box((-X + 0.02, 0.52, opening[-1][0] + 0.02), (X - 0.02, 0.60, front - 0.01), "black", skip="Y")
    m.box((-0.36, 0.42, -0.75), (0.36, 0.56, 0.75), "black", skip="Y")
    # Rock rails under the doors.
    m.box((X - 0.04, 0.50, REAR + 0.72), (X + 0.075, 0.575, front - 0.03), "black", mirror=True)

    # ---- flat-topped mudguards: the shape that makes it look like one of these
    def mudguard(outer, inner, x0, x1):
        for (a, b), (c, d) in zip(zip(outer, outer[1:]), zip(inner, inner[1:])):
            if b[0] > nose:             # beside the lamps, not in front of them
                x0 = 0.62
            at = lambda p, x: (x, p[1], p[0])
            up = (0, b[0] - a[0], a[1] - b[1])
            m.pair([at(a, x0), at(b, x0), at(b, x1 - 0.03), at(a, x1 - 0.03)], "black", up)
            m.pair([at(c, x0), at(d, x0), at(d, x1), at(c, x1)], "black", (0, -up[1], -up[2]))
            m.pair([at(a, x1 - 0.03), at(b, x1 - 0.03), at(d, x1), at(c, x1)], "black", (1, 0.3 * up[1], 0.3 * up[2]))
        for p, q in ((outer[0], inner[0]), (outer[-1], inner[-1])):
            m.pair([(x0, p[1], p[0]), (x1 - 0.03, p[1], p[0]), (x1, q[1], q[0]), (x0, q[1], q[0])], "black", (0, -1, 0))
    mudguard([(REAR - 0.67, 0.62), (REAR - 0.47, 1.05), (REAR + 0.47, 1.05), (REAR + 0.67, 0.60)], opening, X - 0.01, FLARE)
    mudguard([(front - 0.01, 0.60), (FRONT - 0.42, 1.05), (FRONT + 0.36, 1.05), (FRONT + 0.52, 0.86)],
             [(front + 0.05, 0.60), (FRONT - 0.38, 0.98), (FRONT + 0.33, 0.98), (FRONT + 0.46, 0.83)], INNER, FLARE)
    # Lamps in the front edge of the mudguards.
    m.pair([(0.71, 0.905, FRONT + 0.486), (0.90, 0.905, FRONT + 0.486), (0.90, 0.955, FRONT + 0.444), (0.71, 0.955, FRONT + 0.444)], "white", (0, 0.6, 0.8), "Emission")

    # ---- engine bay and bonnet: narrower than the mudguards, and narrower still at the front
    wide, slim, back, low = 0.735, 0.575, 1.225, 1.160
    m.box((-INNER, 0.60, front), (INNER, 1.0, nose - 0.02), "black", skip="Yz")
    m.pair([(wide, 1.0, front), (slim, 1.0, nose), (slim, low - 0.045, nose), (wide, back - 0.045, front)], "paint", OUT)
    m.pair([(wide, back - 0.045, front), (slim, low - 0.045, nose), (slim - 0.05, low, nose - 0.03), (wide - 0.05, back, front)], "paint", (0.7, 0.7, 0))
    m.face([(-wide + 0.05, back, front), (wide - 0.05, back, front), (slim - 0.05, low, nose - 0.03), (-slim + 0.05, low, nose - 0.03)], "paint", (0, 1, 0))
    m.face([(-slim + 0.05, low, nose - 0.03), (slim - 0.05, low, nose - 0.03), (slim, low - 0.045, nose), (-slim, low - 0.045, nose)], "paint", (0, 0.7, 0.7))
    # The step from the bonnet out to the tub, and the black panel under the windscreen.
    m.pair([(X, BELT, cowl), (X, BELT, front), (wide - 0.05, BELT + 0.005, front), (wide - 0.05, BELT + 0.005, cowl)], "paint", (0, 1, 0))
    m.face([(-wide + 0.05, back, cowl), (wide - 0.05, back, cowl), (wide - 0.05, back, front), (-wide + 0.05, back, front)], "black", (0, 1, 0))
    # The V8's scoop.
    lid = lambda z: back + (low - back) * (z - front) / (nose - 0.03 - front)
    z0, z1, h = 1.02, 1.60, 0.055
    m.face([(-0.25, lid(z1) + h, z1 - 0.03), (0.25, lid(z1) + h, z1 - 0.03), (0.23, lid(z0) + 0.035, z0), (-0.23, lid(z0) + 0.035, z0)], "paint", (0, 1, 0))
    m.pair([(0.29, lid(z1), z1), (0.25, lid(z1) + h, z1 - 0.03), (0.23, lid(z0) + 0.035, z0), (0.27, lid(z0), z0 - 0.04)], "paint", (1, 0.6, 0))
    m.face([(-0.29, lid(z1), z1), (0.29, lid(z1), z1), (0.25, lid(z1) + h, z1 - 0.03), (-0.25, lid(z1) + h, z1 - 0.03)], "black", (0, 0.3, 1))
    m.face([(-0.27, lid(z0), z0 - 0.04), (0.27, lid(z0), z0 - 0.04), (0.23, lid(z0) + 0.035, z0), (-0.23, lid(z0) + 0.035, z0)], "paint", (0, 0.5, -1))

    # ---- face: seven slots between round lamps
    z = nose + 0.05
    m.box((-0.61, 0.76, nose - 0.02), (0.61, 1.135, z), "paint", skip="z")
    for i in range(-3, 4):
        x = i * 0.086
        m.face([(x - 0.027, 0.83, z + 0.004), (x + 0.027, 0.83, z + 0.004), (x + 0.027, 1.09, z + 0.004), (x - 0.027, 1.09, z + 0.004)], "black", (0, 0, 1))
    for s in (1, -1):
        c = (s * 0.455, 0.985, z)
        m.tube(c, add(c, (0, 0, 0.025)), 0.125, 0.118, "black", 12)
        m.disc(add(c, (0, 0, 0.025)), (0, 0, 1), 0.118, "black", 12, inner=0.100)
        m.disc(add(c, (0, 0, 0.021)), (0, 0, 1), 0.100, "white", 12, "Emission")
    # A short steel bumper that leaves the tyres clear.
    lo, hi, zb, ze = 0.56, 0.745, nose - 0.06, 2.20
    m.box((-0.42, lo, zb), (0.42, hi, ze), "black")
    m.pair([(0.42, lo, ze), (0.70, lo + 0.05, ze - 0.12), (0.70, hi, ze - 0.12), (0.42, hi, ze)], "black", (0.4, 0, 1))
    m.pair([(0.42, hi, zb), (0.42, hi, ze), (0.70, hi, ze - 0.12), (0.70, hi, zb + 0.06)], "black", (0, 1, 0))
    m.pair([(0.42, lo, zb), (0.42, lo, ze), (0.70, lo + 0.05, ze - 0.12), (0.70, lo + 0.05, zb + 0.06)], "black", (0, -1, 0))
    m.pair([(0.70, lo + 0.05, zb + 0.06), (0.70, lo + 0.05, ze - 0.12), (0.70, hi, ze - 0.12), (0.70, hi, zb + 0.06)], "black", OUT)
    m.pair([(0.42, lo, zb), (0.70, lo + 0.05, zb + 0.06), (0.70, hi, zb + 0.06), (0.42, hi, zb)], "black", (0, 0, -1))
    m.pair([(0.47, 0.645, ze - 0.012), (0.62, 0.645, ze - 0.076), (0.62, 0.70, ze - 0.076), (0.47, 0.70, ze - 0.012)], "white", (0.4, 0, 1), "Emission")

    # ---- cabin
    x0, x1, y0, y1 = X - 0.015, 0.69, BELT, ROOF - 0.06
    a_low, a_top, d_low, d_top = cowl, 0.42, tail, -2.17
    def on_side(z, t):
        return (x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, z)
    m.pair([on_side(a_low, 0), on_side(d_low, 0), on_side(d_top, 1), on_side(a_top, 1)], "paint", OUT)
    m.pair([(X, BELT, a_low), (X, BELT, tail), (x0, y0, d_low), (x0, y0, a_low)], "paint", (0, 1, 0))
    m.face([(-x0, y0, a_low), (x0, y0, a_low), (x1, y1, a_top), (-x1, y1, a_top)], "paint", (0, 0.3, 1))
    m.face([(-x0, y0, d_low), (x0, y0, d_low), (x1, y1, d_top), (-x1, y1, d_top)], "paint", (0, 0, -1))
    e = 0.05
    m.face([(-x1 + e, ROOF, a_top - 0.10), (x1 - e, ROOF, a_top - 0.10), (x1 - e, ROOF, d_top + 0.06), (-x1 + e, ROOF, d_top + 0.06)], "paint", (0, 1, 0))
    m.pair([(x1, y1, a_top), (x1, y1, d_top), (x1 - e, ROOF, d_top + 0.06), (x1 - e, ROOF, a_top - 0.10)], "paint", (0.7, 0.7, 0))
    m.face([(-x1, y1, a_top), (x1, y1, a_top), (x1 - e, ROOF, a_top - 0.10), (-x1 + e, ROOF, a_top - 0.10)], "paint", (0, 0.7, 0.7))
    m.face([(-x1, y1, d_top), (x1, y1, d_top), (x1 - e, ROOF, d_top + 0.06), (-x1 + e, ROOF, d_top + 0.06)], "paint", (0, 0.7, -0.7))
    # Seams between the roof panels, which lift off.
    for zs in (-0.36, -1.24):
        m.face([(-x1 + e, ROOF + 0.003, zs - 0.012), (x1 - e, ROOF + 0.003, zs - 0.012), (x1 - e, ROOF + 0.003, zs + 0.012), (-x1 + e, ROOF + 0.003, zs + 0.012)], "black", (0, 1, 0))

    # ---- glass, a hair outside the panels, in black surrounds
    layers = ((0.022, 0.005, "black", "Material"), (0, 0.010, "glass", "Windows"))
    def window(z00, z01, z10, z11, low, high):
        for grow, lift, colour, material in layers:
            t0, t1 = low - grow / (y1 - y0), high + grow / (y1 - y0)
            p = [on_side(z00 + grow, t0), on_side(z01 - grow, t0), on_side(z11 - grow, t1), on_side(z10 + grow, t1)]
            m.pair([(x + lift, y, z) for x, y, z in p], colour, OUT, material)
    window(0.55, -0.29, 0.34, -0.29, 0.06, 0.89)    # front door
    window(-0.42, -1.17, -0.42, -1.17, 0.06, 0.89)  # back door
    window(-1.31, -2.11, -1.31, -2.07, 0.06, 0.89)  # load space
    def across(z_low, z_top, half_low, half_top, low, high, out):
        z = lambda t: z_low + (z_top - z_low) * t
        for grow, lift, colour, material in layers:
            t0, t1 = low - grow / (y1 - y0), high + grow / (y1 - y0)
            m.face([(-half_low - grow, y0 + (y1 - y0) * t0, z(t0) + lift * out), (half_low + grow, y0 + (y1 - y0) * t0, z(t0) + lift * out),
                    (half_top + grow, y0 + (y1 - y0) * t1, z(t1) + lift * out), (-half_top - grow, y0 + (y1 - y0) * t1, z(t1) + lift * out)], colour, (0, 0.2, out), material)
    across(a_low, a_top, 0.70, 0.62, 0.08, 0.91, 1)
    across(d_low, d_top, 0.64, 0.57, 0.10, 0.88, -1)

    # ---- doors, handles, mirrors
    for z in (0.66, -0.355, -1.24):
        low = SILL + 0.02 if z > -1 else crease + 0.025
        m.pair([(X + 0.003, low, z - 0.007), (X + 0.003, low, z + 0.007), (X + 0.003, BELT, z + 0.007), (X + 0.003, BELT, z - 0.007)], "black", OUT)
    for z in (-0.24, -1.11):
        m.box((X, 1.11, z - 0.09), (X + 0.035, 1.15, z + 0.09), "black", taper=0.008, mirror=True, skip="x")
    m.box((x0 - 0.01, 1.27, 0.47), (x0 + 0.10, 1.315, 0.535), "black", mirror=True, skip="x")
    m.box((x0 + 0.05, 1.28, 0.45), (x0 + 0.225, 1.50, 0.55), "black", taper=0.014, mirror=True)
    m.pair([(x0 + 0.07, 1.30, 0.447), (x0 + 0.205, 1.30, 0.447), (x0 + 0.195, 1.475, 0.459), (x0 + 0.08, 1.475, 0.459)], "silver", (0, 0, -1))

    # ---- back: the full-size spare, square lamps on the corners, steel bumper
    c = (0.0, 1.06, tail)
    m.tube(c, add(c, (0, 0, -0.06)), 0.16, 0.16, "black", 8)
    m.tube(add(c, (0, 0, -0.05)), add(c, (0, 0, -0.08)), RADIUS - 0.04, RADIUS, "black", 14)
    m.tube(add(c, (0, 0, -0.08)), add(c, (0, 0, -0.305)), RADIUS, RADIUS, "black", 14)
    m.tube(add(c, (0, 0, -0.305)), add(c, (0, 0, -0.335)), RADIUS, RADIUS - 0.045, "black", 14)
    m.disc(add(c, (0, 0, -0.05)), (0, 0, 1), RADIUS - 0.04, "black", 14)
    m.disc(add(c, (0, 0, -0.335)), (0, 0, -1), RADIUS - 0.045, "black", 14, inner=RIM)
    lip, dish = ring(add(c, (0, 0, -0.335)), (0, 0, -1), RIM, 14), ring(add(c, (0, 0, -0.300)), (0, 0, -1), RIM - 0.03, 14)
    for i in range(14):
        j = (i + 1) % 14
        m.face([lip[i], lip[j], dish[j], dish[i]], "silver", (0, 0, -1))
    m.disc(add(c, (0, 0, -0.300)), (0, 0, -1), RIM - 0.03, "silver", 14)
    m.box((0.60, 0.86, tail - 0.045), (0.815, 1.13, tail + 0.05), "black", mirror=True, skip="Z")
    m.pair([(0.625, 0.885, tail - 0.049), (0.79, 0.885, tail - 0.049), (0.79, 1.105, tail - 0.049), (0.625, 1.105, tail - 0.049)], "white", (0, 0, -1), "Emission")
    m.box((-0.80, 0.55, tail - 0.13), (0.80, 0.72, tail + 0.04), "black", taper=0.012)
    for s in (1, -1):
        for x in (0.50, 0.61):
            m.tube((s * x, 0.50, tail + 0.05), (s * x, 0.50, tail - 0.15), 0.042, 0.042, "silver", 6)
            m.disc((s * x, 0.50, tail - 0.151), (0, 0, -1), 0.032, "black", 6)
    return m


if __name__ == "__main__":
    write(sys.argv[1], "tools/models/wrangler.py", body(), (196, 84, 20), WHEELBASE, TRACK, RADIUS, TYRE, RIM)
