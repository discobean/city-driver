"""Shared by the scripts that build low-poly cars as GLBs, laid out like the lpc_*.glb cars.

A Body and four wheels (FLW, FRW, RLW, RRW) under RootNode, facing +z with the car's left at +x, the
road at y = 0, real size in metres. Three materials share one small palette: paint, Windows, Emission.
"""
import json, math, struct, zlib

# The same few colours on every car: its paint, black trim, dark glass, white lamps front and back.
TRIM = dict(black=(26, 26, 28), silver=(200, 202, 206), glass=(32, 32, 34), white=(255, 255, 255))
# Any car may use these too, as extra palette entries.
EXTRA = dict(blue=(38, 72, 158), red=(190, 30, 32), lamp=(74, 20, 24), amber=(214, 106, 24))
NAMES = ["paint", *TRIM, *EXTRA]
MATERIALS = ["Material", "Emission", "Windows"]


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

    def pipe(self, points, radius, colour, sides=6, mirror=False):
        """A bent tube through these points, closed at both ends."""
        for k in (1, -1) if mirror else (1,):
            at = [(k * x, y, z) for x, y, z in points]
            ways = [unit(sub(b, a)) for a, b in zip(at, at[1:])]
            turns = [ways[0]] + [unit(add(a, b)) for a, b in zip(ways, ways[1:])] + [ways[-1]]
            # Carry one ring along the pipe, so that it does not twist between bends.
            first = ring(at[0], ways[0], radius, sides)
            rings = [first]
            for i, way in enumerate(ways):
                n, to = turns[i + 1], at[i + 1]
                rings.append([add(p, scale(way, dot(sub(to, p), n) / dot(way, n))) for p in rings[-1]])
            for i, (a, b) in enumerate(zip(rings, rings[1:])):
                centre = scale(add(at[i], at[i + 1]), 0.5)
                for j in range(sides):
                    q = [a[j], a[(j + 1) % sides], b[(j + 1) % sides], b[j]]
                    self.face(q, colour, sub(scale(add(add(q[0], q[1]), add(q[2], q[3])), 0.25), centre))
            self.face(rings[0], colour, scale(ways[0], -1))
            self.face(rings[-1], colour, ways[-1])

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


def arch(axle, height, radius, steps=8, squash=1.0):
    """Points over a wheel from back to front: the opening in the body side."""
    return [(axle - radius * math.cos(math.pi * i / steps), height + radius * squash * math.sin(math.pi * i / steps)) for i in range(steps + 1)]


def wheel(side, radius, width, rim):
    """About as detailed as the other cars' wheels. The Godot game hides these and draws its own."""
    m, w, r = Mesh(), width / 2, radius
    a, b = (-w, 0, 0), (w, 0, 0)
    m.tube(add(a, (0.03, 0, 0)), add(b, (-0.03, 0, 0)), r, r, "black", 14)
    for s, e in ((-1, a), (1, b)):
        m.tube(add(e, (-0.03 * s, 0, 0)), e, r, r - 0.045, "black", 14)
        if s == side:
            m.disc(e, (s, 0, 0), r - 0.045, "black", 14, inner=rim)
    # A dished rim.
    lip, dish = ring((side * w, 0, 0), (side, 0, 0), rim, 14), ring((side * (w - 0.03), 0, 0), (side, 0, 0), rim - 0.03, 14)
    for i in range(14):
        j = (i + 1) % 14
        m.face([lip[i], lip[j], dish[j], dish[i]], "silver", (side, 0, 0))
    m.disc((side * (w - 0.03), 0, 0), (side, 0, 0), rim - 0.03, "silver", 14)
    m.disc((-side * w, 0, 0), (-side, 0, 0), r - 0.045, "black", 14)
    return m


def png(colours):
    raw = b"\0" + b"".join(bytes(c) for c in colours)
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", len(colours), 1, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def write(path, builder, shell, paint, wheelbase, track, radius, width, rim):
    """Saves the body with four wheels. The builder is the script that made it."""
    palette = dict(paint=paint, **TRIM, **EXTRA)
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

    node("Body", shell)
    for name, side, z in (("FLW", 1, wheelbase / 2), ("FRW", -1, wheelbase / 2), ("RLW", 1, -wheelbase / 2), ("RRW", -1, -wheelbase / 2)):
        node(name, wheel(side, radius, width, rim), (side * track / 2, radius, z))
    nodes.append(dict(name="RootNode", children=list(range(5))))
    image = view(png(palette.values()))
    while len(blob) % 4:
        blob.append(0)
    material = lambda name: dict(name=name, pbrMetallicRoughness=dict(baseColorTexture=dict(index=0), metallicFactor=0, roughnessFactor=0.6))
    doc = dict(asset=dict(version="2.0", generator=builder), scene=0, scenes=[dict(nodes=[5])], nodes=nodes, meshes=meshes,
               materials=[material(n) for n in MATERIALS], textures=[dict(source=0, sampler=0)], samplers=[dict(magFilter=9728, minFilter=9728)],
               images=[dict(bufferView=image, mimeType="image/png", name="ColorVar1")], accessors=accessors, bufferViews=views, buffers=[dict(byteLength=len(blob))])
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(text) + 8 + len(blob)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(blob), b"BIN\0") + blob)
    print(f"{path}: body {shell.triangles()} triangles, wheel {wheel(1, radius, width, rim).triangles()}")
