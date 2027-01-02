using Godot;

namespace CityDriver;

/// <summary>
/// The tail lamps: dark red, and bright red while braking. Every model has its lamps, front and back, in a material of
/// their own, mostly white. This takes the back ones out of the model and puts red ones in their place.
/// </summary>
public partial class BrakeLights : Node3D
{
    static readonly StandardMaterial3D Dark = new() { AlbedoColor = Color.Color8(128, 6, 10), Roughness = 0.6f };
    static readonly StandardMaterial3D Bright = new() { AlbedoColor = new(1, 0.04f, 0.03f), ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded };
    readonly MeshInstance3D _lenses;

    public bool Lit { get => _lenses.MaterialOverride == Bright; set => _lenses.MaterialOverride = value ? Bright : Dark; }

    /// <summary>Lamps found on the left and on the right, in square metres.</summary>
    public (float Left, float Right) Area { get; private set; }

    /// <param name="model">A car's model, facing +z.</param>
    public BrakeLights(Node3D model)
    {
        Name = "BrakeLights";
        var surface = new SurfaceTool();
        surface.Begin(Mesh.PrimitiveType.Triangles);
        var meshes = model.FindChildren("*", "MeshInstance3D", owned: false).Cast<MeshInstance3D>().Select(m => (Node: m, At: Within(model, m))).ToList();
        float back = meshes.Min(m => (m.At * m.Node.Mesh.GetAabb()).Position.Z);
        foreach (var (node, at) in meshes)
        {
            var mesh = node.Mesh;
            var rest = new ArrayMesh();
            for (int s = 0; s < mesh.GetSurfaceCount(); s++)
            {
                var arrays = mesh.SurfaceGetArrays(s);
                string name = mesh.SurfaceGetMaterial(s)?.ResourceName ?? "";
                if (!name.Contains("Light") && !name.Contains("Emission"))
                {
                    Keep(rest, arrays, mesh.SurfaceGetMaterial(s));
                    continue;
                }
                var points = arrays[(int)Mesh.ArrayType.Vertex].AsVector3Array();
                var index = arrays[(int)Mesh.ArrayType.Index].AsInt32Array();
                if (index.Length == 0) index = [.. Enumerable.Range(0, points.Length)];
                List<int> front = [];
                for (int i = 0; i < index.Length; i += 3)
                {
                    Vector3 a = at * points[index[i]], b = at * points[index[i + 1]], c = at * points[index[i + 2]];
                    var middle = (a + b + c) / 3;
                    var twice = (c - a).Cross(b - a);       // Godot's triangles turn clockwise
                    if (middle.Z > back / 2)
                    {
                        front.AddRange(index[i..(i + 3)]);
                        continue;
                    }
                    if (middle.X > 0) Area = Area with { Left = Area.Left + twice.Length() / 2 }; else Area = Area with { Right = Area.Right + twice.Length() / 2 };
                    surface.SetNormal(twice.Normalized());
                    foreach (var p in new[] { a, b, c }) surface.AddVertex(p);
                }
                if (front.Count == 0) continue;
                arrays[(int)Mesh.ArrayType.Index] = front.ToArray();
                Keep(rest, arrays, mesh.SurfaceGetMaterial(s));
            }
            node.Mesh = rest;
        }
        AddChild(_lenses = new()
        {
            Mesh = surface.Commit(),
            CastShadow = GeometryInstance3D.ShadowCastingSetting.Off,
            MaterialOverride = Dark,
        });
    }

    static void Keep(ArrayMesh mesh, Godot.Collections.Array surface, Material? material)
    {
        mesh.AddSurfaceFromArrays(Mesh.PrimitiveType.Triangles, surface);
        mesh.SurfaceSetMaterial(mesh.GetSurfaceCount() - 1, material);
    }

    static Transform3D Within(Node3D root, Node3D node)
    {
        var at = node.Transform;
        for (var up = node.GetParent() as Node3D; up is not null && up != root; up = up.GetParent() as Node3D) at = up.Transform * at;
        return at;
    }
}
