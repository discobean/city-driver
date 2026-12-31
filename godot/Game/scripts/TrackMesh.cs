using CityDriver.Sim;
using CityDriver.Sim.Terrain;
using Godot;

namespace CityDriver;

/// <summary>Draws a stunt track: a striped road with painted edges, on walls that reach the ground.</summary>
public static class TrackMesh
{
    const double Edge = 0.4, StartLine = 5;       // m; the line is ahead of where the cars start
    const int Lanes = 8;

    static readonly Color Light = new(0.40f, 0.41f, 0.43f), Dark = new(0.34f, 0.35f, 0.37f), White = new(0.88f, 0.87f, 0.82f), Black = new(0.06f, 0.06f, 0.07f),
        Yellow = new(0.90f, 0.68f, 0.12f), Red = new(0.74f, 0.17f, 0.12f), Cream = new(0.80f, 0.74f, 0.60f), Brick = new(0.55f, 0.20f, 0.14f),
        Post = new(0.13f, 0.12f, 0.11f), Plank = new(0.42f, 0.33f, 0.22f);

    /// <summary>Colours that take turns along the edges and the walls, each for so many metres.</summary>
    public readonly record struct Style(Color EdgeA, Color EdgeB, double EdgeBar, Color WallA, Color WallB, double WallBar);
    public static readonly Style Fairground = new(Yellow, White, 4, Brick, Cream, 4), Timber = new(Yellow, Black, 2, Post, Plank, 1);

    public static MeshInstance3D Build(StuntTrack track, ProvingGround ground, Style style)
    {
        var vertices = new List<Vector3>();
        var normals = new List<Vector3>();
        var colours = new List<Color>();

        // Two triangles, facing the way of the normal: clockwise from the front in Godot.
        void Quad(Vec3 a, Vec3 b, Vec3 c, Vec3 d, Vec3 normal, Color colour)
        {
            if ((b - a).Cross(c - a).Dot(normal) > 0) (b, d) = (d, b);
            foreach (var v in (Vec3[])[a, b, c, a, c, d]) { vertices.Add(Axes.ToGodot(v)); normals.Add(Axes.ToGodot(normal)); colours.Add(colour); }
        }
        Vec3 Top(double s, double left) { var p = track.At(s, left); return new(p.X, p.Y, track.Height(p)); }
        Vec3 Foot(Vec3 top) => top with { Z = ground.Height(top.X, top.Y) - 0.1 };

        double half = StuntTrack.Width / 2;
        double[] across = [-half, .. Enumerable.Range(0, Lanes + 1).Select(i => -half + Edge + i * (StuntTrack.Width - 2 * Edge) / Lanes), half];
        // A metre at a time, with a cut exactly at each side of a gap.
        double[] along = [.. Enumerable.Range(0, (int)track.Length + 1).Select(i => (double)i).Concat(track.Gaps.SelectMany(g => (double[])[g.From, g.To])).Append(track.Length).Distinct().Order()];
        for (int i = 0; i + 1 < along.Length; i++)
        {
            double s = along[i], t = along[i + 1], middle = (s + t) / 2;
            if (t - s < 1e-6 || track.Gaps.Any(g => middle > g.From && middle < g.To)) continue;
            bool Turn(double bar) => (int)(s / bar) % 2 == 0;
            bool odd = Turn(4), warn = track.Gaps.Any(g => middle > g.From - 24 && middle < g.From);
            double line = s - track.Start - StartLine;
            var spot = track.At(middle);
            for (int j = 0; j + 1 < across.Length; j++)
            {
                var colour = j == 0 || j == across.Length - 2 ? Turn(style.EdgeBar) ? warn ? Red : style.EdgeA : style.EdgeB
                    : line is >= 0 and < 2 ? ((int)line + j) % 2 == 0 ? White : Black
                    : odd ? Light : Dark;
                double left = (across[j] + across[j + 1]) / 2;
                var road = track.Above(track.At(middle, left).X, track.At(middle, left).Y)!.Value;
                Quad(Top(s, across[j]), Top(t, across[j]), Top(t, across[j + 1]), Top(s, across[j + 1]), road.Normal, colour);
            }
            foreach (int side in (int[])[-1, 1])
            {
                Vec3 a = Top(s, side * half), b = Top(t, side * half);
                Quad(a, b, Foot(b), Foot(a), new Vec3(-Math.Sin(spot.Heading), Math.Cos(spot.Heading), 0) * side, Turn(style.WallBar) ? style.WallA : style.WallB);
            }
        }
        foreach (var (from, to) in track.Gaps)
            foreach (var (s, way) in new[] { (from, 1), (to, -1) })
            {
                Vec3 a = Top(s, -half), b = Top(s, half);
                double heading = track.At(s).Heading;
                Quad(a, b, Foot(b), Foot(a), new Vec3(Math.Cos(heading), Math.Sin(heading), 0) * way, Red);
            }

        var arrays = new Godot.Collections.Array();
        arrays.Resize((int)Mesh.ArrayType.Max);
        arrays[(int)Mesh.ArrayType.Vertex] = vertices.ToArray();
        arrays[(int)Mesh.ArrayType.Normal] = normals.ToArray();
        arrays[(int)Mesh.ArrayType.Color] = colours.ToArray();
        var mesh = new ArrayMesh();
        mesh.AddSurfaceFromArrays(Mesh.PrimitiveType.Triangles, arrays);
        return new() { Mesh = mesh, MaterialOverride = new StandardMaterial3D { VertexColorUseAsAlbedo = true, VertexColorIsSrgb = true, Roughness = 0.95f } };
    }
}
