#!/usr/bin/env python3
"""Builds a low-poly hot rod after the one in Stunt Car Racer: a bare red tube frame round a big V8.

    python3 tools/models/stuntcar.py src/assets/lpc_stuntcar.glb
"""
import sys
from lowpoly import Mesh, add, write

WHEELBASE, TRACK, RADIUS, TYRE, RIM = 2.70, 1.66, 0.386, 0.325, 0.19
FRONT, REAR = WHEELBASE / 2, -WHEELBASE / 2
THICK, THIN = 0.052, 0.032          # tube radius


def body():
    m = Mesh()
    OUT, UP, AHEAD, BACK = (1, 0, 0), (0, 1, 0), (0, 0, 1), (0, 0, -1)

    # ---- floor and tub: black, with blue panels beside the driver
    m.box((-0.40, 0.30, -1.70), (0.40, 0.36, 1.50), "black")
    m.box((-0.44, 0.34, -1.02), (0.44, 0.50, 0.28), "black", skip="Y")
    m.pair([(0.47, 0.38, -1.00), (0.47, 0.38, 0.26), (0.47, 0.74, 0.20), (0.47, 0.82, -1.00)], "blue", OUT)
    m.pair([(0.455, 0.38, -1.00), (0.455, 0.38, 0.26), (0.455, 0.74, 0.20), (0.455, 0.82, -1.00)], "black", (-1, 0, 0))
    m.face([(-0.45, 0.34, 0.26), (0.45, 0.34, 0.26), (0.45, 0.80, 0.22), (-0.45, 0.80, 0.22)], "black", AHEAD)     # firewall
    m.face([(-0.45, 0.34, 0.25), (0.45, 0.34, 0.25), (0.45, 0.80, 0.21), (-0.45, 0.80, 0.21)], "black", BACK)
    m.face([(-0.45, 0.36, -1.00), (0.45, 0.36, -1.00), (0.43, 0.98, -1.06), (-0.43, 0.98, -1.06)], "blue", BACK)
    m.face([(-0.45, 0.36, -0.99), (0.45, 0.36, -0.99), (0.43, 0.98, -1.05), (-0.43, 0.98, -1.05)], "black", AHEAD)

    # ---- frame: rails low and high from the nose to the tail
    m.pipe([(0.40, 0.40, 1.52), (0.46, 0.38, 0.80), (0.52, 0.38, 0.25), (0.52, 0.38, -1.05), (0.40, 0.42, -1.72)], THICK, "paint", mirror=True)
    m.pipe([(0.40, 0.66, 1.46), (0.47, 0.76, 0.75), (0.51, 0.80, 0.22)], THICK, "paint", mirror=True)
    m.pipe([(0.40, 0.40, 1.50), (0.40, 0.68, 1.45)], THICK, "paint", mirror=True)
    m.pipe([(0.46, 0.38, 0.80), (0.51, 0.80, 0.22), (0.52, 0.38, 0.25)], THIN, "paint", mirror=True)
    m.pipe([(-0.42, 0.67, 1.45), (0.42, 0.67, 1.45)], THICK, "paint")
    # Roll cage: up the front of the doors, over, and down to the tail.
    m.pipe([(0.52, 0.38, 0.22), (0.51, 0.82, 0.20), (0.42, 1.36, -0.28), (0.42, 1.38, -0.98), (0.50, 0.84, -1.04), (0.52, 0.38, -1.05)], THICK, "paint", mirror=True)
    m.pipe([(0.51, 0.82, 0.20), (0.50, 0.86, -1.03)], THICK, "paint", mirror=True)
    m.pipe([(0.42, 1.36, -0.96), (0.42, 0.78, -1.66), (0.40, 0.42, -1.72)], THICK, "paint", mirror=True)
    m.pipe([(0.42, 0.78, -1.64), (0.50, 0.84, -1.04)], THIN, "paint", mirror=True)
    for y, z, x in ((1.365, -0.28, 0.43), (1.385, -0.98, 0.43), (0.82, 0.20, 0.51), (0.78, -1.65, 0.43), (0.42, -1.72, 0.41)):
        m.pipe([(-x, y, z), (x, y, z)], THICK, "paint")
    m.pipe([(-0.42, 1.34, -0.99), (0.48, 0.86, -1.04)], THIN, "paint")
    # Roof and its sloping sides.
    m.face([(-0.40, 1.425, -0.27), (0.40, 1.425, -0.27), (0.40, 1.445, -0.97), (-0.40, 1.445, -0.97)], "blue", UP)
    m.face([(-0.40, 1.415, -0.27), (0.40, 1.415, -0.27), (0.40, 1.435, -0.97), (-0.40, 1.435, -0.97)], "black", (0, -1, 0))

    # ---- engine: block, sump, two banks leaning out, a blower on top with its scoop
    m.box((-0.20, 0.34, 0.42), (0.20, 0.62, 1.16), "silver")
    m.box((-0.16, 0.28, 0.50), (0.16, 0.36, 1.08), "black", skip="Y")
    for s in (1, -1):
        lean = lambda x, y, z: (s * (0.10 + 0.72 * x + 0.60 * y), 0.56 - 0.60 * x + 0.80 * y, z)
        def slab(x0, x1, y0, y1, z0, z1, colour):
            p = [[lean(x, y, z) for z in (z0, z1)] for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
            for i, out in enumerate(((-0.6 * s, -0.8, 0), (0.72 * s, -0.6, 0), (0.6 * s, 0.8, 0), (-0.72 * s, 0.6, 0))):
                m.face([p[i][0], p[i][1], p[(i + 1) % 4][1], p[(i + 1) % 4][0]], colour, out)
            m.face([q[0] for q in p], colour, BACK)
            m.face([q[1] for q in p], colour, AHEAD)
        slab(-0.02, 0.18, 0.0, 0.20, 0.44, 1.14, "silver")
        slab(0.0, 0.16, 0.20, 0.27, 0.46, 1.12, "paint")
        # Headers: four thick red pipes curling out and down from each bank.
        for i in range(4):
            z = 0.47 + 0.130 * i
            m.pipe([(s * 0.30, 0.62, z), (s * 0.44, 0.645, z + 0.02), (s * 0.55, 0.56, z + 0.04), (s * 0.57, 0.42, z + 0.03)], 0.045, "paint")
        m.pipe([(s * 0.575, 0.42, 0.92), (s * 0.60, 0.40, 0.56), (s * 0.64, 0.36, 0.30), (s * 0.66, 0.34, -0.72)], 0.055, "silver")
        m.disc((s * 0.66, 0.34, -0.724), BACK, 0.040, "black", 6)
    m.box((-0.15, 0.74, 0.48), (0.15, 0.94, 1.08), "silver", taper=0.03)
    for i in range(5):                                          # ribs of the blower
        z = 0.555 + i * 0.105
        m.box((-0.155, 0.76, z), (0.155, 0.925, z + 0.03), "black", taper=0.028, skip="y")
    m.box((-0.13, 0.94, 0.58), (0.13, 1.00, 0.98), "black", skip="y")
    m.box((-0.15, 1.00, 0.54), (0.15, 1.14, 1.00), "silver", taper=0.025, skip="Z")
    m.face([(-0.15, 1.00, 1.00), (0.15, 1.00, 1.00), (0.125, 1.14, 0.975), (-0.125, 1.14, 0.975)], "black", AHEAD)
    for y, r in ((0.46, 0.105), (0.84, 0.085)):                 # pulleys and the blower's belt
        m.tube((0, y, 1.10), (0, y, 1.21), r, r, "black", 10)
        m.disc((0, y, 1.21), AHEAD, r, "silver", 10)
    m.box((-0.09, 0.46, 1.15), (0.09, 0.84, 1.19), "black", skip="yY")

    # ---- nose: the row of fat red pipes, curling over from the frame and under again
    for i in range(6):
        x = (i - 2.5) * 0.150
        m.pipe([(x, 0.62, 1.42), (x, 0.70, 1.56), (x, 0.62, 1.71), (x, 0.45, 1.76), (x, 0.32, 1.68), (x, 0.32, 1.50)], 0.066, "paint")
    m.box((-0.36, 0.40, 1.34), (0.36, 0.64, 1.42), "black")      # radiator
    for s in (1, -1):
        c = (s * 0.36, 0.83, 1.50)
        m.tube(add(c, (0, 0, -0.12)), c, 0.05, 0.085, "black", 8)
        m.disc(c, AHEAD, 0.085, "white", 8, "Emission")
        m.pipe([(s * 0.36, 0.66, 1.44), (s * 0.36, 0.80, 1.44)], 0.022, "black")

    # ---- suspension arms and springs, and the back axle's trailing arms
    for y in (0.34, 0.50):
        m.pipe([(0.42, y + 0.02, FRONT + 0.16), (0.66, y, FRONT), (0.44, y + 0.02, FRONT - 0.22)], 0.020, "black", mirror=True)
    m.pipe([(0.60, 0.38, FRONT - 0.03), (0.42, 0.72, FRONT - 0.03)], 0.040, "silver", mirror=True)
    m.pipe([(0.52, 0.40, -0.66), (0.55, 0.36, REAR)], 0.028, "black", mirror=True)
    m.pipe([(0.52, 0.42, REAR - 0.05), (0.44, 0.86, REAR - 0.20)], 0.040, "silver", mirror=True)

    # ---- tail: fuel drum behind the seat, lamps, a push bar
    m.tube((-0.34, 0.62, -1.38), (0.34, 0.62, -1.38), 0.17, 0.17, "silver", 10)
    for s in (1, -1):
        m.disc((s * 0.34, 0.62, -1.38), (s, 0, 0), 0.17, "silver", 10)
        m.tube((s * 0.18, 0.62, -1.38), (s * 0.22, 0.62, -1.38), 0.176, 0.176, "black", 10)
        m.box((s * 0.33 - 0.055, 0.62, -1.76), (s * 0.33 + 0.055, 0.72, -1.70), "black")
        m.face([(s * 0.33 - 0.042, 0.633, -1.763), (s * 0.33 + 0.042, 0.633, -1.763), (s * 0.33 + 0.042, 0.707, -1.763), (s * 0.33 - 0.042, 0.707, -1.763)], "white", BACK, "Emission")
    m.pipe([(0.40, 0.42, -1.70), (0.40, 0.42, -1.90)], THIN, "paint", mirror=True)
    m.pipe([(-0.52, 0.42, -1.90), (0.52, 0.42, -1.90)], THICK, "paint")

    # ---- driver: white overalls, red helmet, black visor
    m.box((-0.24, 0.42, -0.95), (0.24, 1.00, -0.84), "black", taper=0.02)                # seat
    m.box((-0.24, 0.40, -0.90), (0.24, 0.50, -0.38), "black")
    m.box((-0.19, 0.50, -0.84), (0.19, 0.96, -0.60), "white", taper=0.04)
    m.pipe([(0.10, 0.54, -0.66), (0.13, 0.62, -0.26), (0.12, 0.46, 0.08)], 0.070, "white", mirror=True)
    m.pipe([(0.21, 0.90, -0.72), (0.27, 0.70, -0.52), (0.13, 0.78, -0.24)], 0.050, "white", mirror=True)
    m.box((-0.055, 0.94, -0.76), (0.055, 1.02, -0.66), "white", skip="yY")
    rows = [(0.99, 0.095), (1.05, 0.135), (1.14, 0.140), (1.22, 0.105), (1.255, 0.045)]
    for (y0, r0), (y1, r1) in zip(rows, rows[1:]):
        m.tube((0, y0, -0.70), (0, y1, -0.70), r0, r1, "paint", 8)
    m.disc((0, 1.255, -0.70), UP, 0.045, "paint", 8)
    m.face([(-0.085, 1.07, -0.558), (0.085, 1.07, -0.558), (0.085, 1.15, -0.556), (-0.085, 1.15, -0.556)], "black", AHEAD)
    m.pair([(0.085, 1.07, -0.560), (0.128, 1.07, -0.650), (0.128, 1.15, -0.650), (0.085, 1.15, -0.558)], "black", (0.9, 0, 0.5))
    # Steering wheel and dashboard.
    m.disc((0, 0.78, -0.20), (0, 0.45, -1), 0.155, "black", 10, inner=0.115)
    m.disc((0, 0.78, -0.20), (0, -0.45, 1), 0.155, "black", 10, inner=0.115)
    m.pipe([(0, 0.78, -0.20), (0, 0.66, 0.20)], 0.022, "black")
    m.pipe([(-0.14, 0.78, -0.20), (0.14, 0.78, -0.20)], 0.014, "black", 4)
    m.box((-0.44, 0.70, 0.12), (0.44, 0.80, 0.22), "black")
    return m


if __name__ == "__main__":
    write(sys.argv[1], "tools/models/stuntcar.py", body(), (200, 38, 22), WHEELBASE, TRACK, RADIUS, TYRE, RIM)
