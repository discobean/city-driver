using Godot;

namespace CityDriver;

/// <summary>
/// The tail lamps, lit red. Every model has its lamps, front and back, in a material of their own. This lays a red
/// copy of the back ones over them, shown while braking.
/// </summary>
public partial class BrakeLights : Node3D
{
    const float Lift = 0.003f;      // m in front of the lenses

    /// <summary>Lamps found on the left and on the right, in square metres.</summary>
    public (float Left, float Right) Area { get; private set; }

    /// <param name="model">A car's model, facing +z.</param>
    public BrakeLights(Node3D model)
    {
        Name = "BrakeLights";
        Visible = false;
        var surface = new SurfaceTool();
        surface.Begin(Mesh.PrimitiveType.Triangles);
        var meshes = model.FindChildren("*", "MeshInstance3D", owned: false).Cast<MeshInstance3D>().Select(m => (m.Mesh, At: Within(model, m))).ToList();
        float back = meshes.Min(m => (m.At * m.Mesh.GetAabb()).Position.Z);
        foreach (var (mesh, at) in meshes)
            for (int s = 0; s < mesh.GetSurfaceCount(); s++)
            {
                string name = mesh.SurfaceGetMaterial(s)?.ResourceName ?? "";
                if (!name.Contains("Light") && !name.Contains("Emission")) continue;
                var arrays = mesh.SurfaceGetArrays(s);
                var points = arrays[(int)Mesh.ArrayType.Vertex].AsVector3Array();
                var index = arrays[(int)Mesh.ArrayType.Index].AsInt32Array();
                if (index.Length == 0) index = [.. Enumerable.Range(0, points.Length)];
                for (int i = 0; i < index.Length; i += 3)
                {
                    Vector3 a = at * points[index[i]], b = at * points[index[i + 1]], c = at * points[index[i + 2]];
                    var middle = (a + b + c) / 3;
                    var twice = (c - a).Cross(b - a);       // Godot's triangles turn clockwise
                    if (middle.Z > back / 2 || twice.LengthSquared() < 1e-12f) continue;
                    if (middle.X > 0) Area = Area with { Left = Area.Left + twice.Length() / 2 }; else Area = Area with { Right = Area.Right + twice.Length() / 2 };
                    var lift = twice.Normalized() * Lift;
                    foreach (var p in new[] { a, b, c }) surface.AddVertex(p + lift);
                }
            }
        AddChild(new MeshInstance3D
        {
            Mesh = surface.Commit(),
            CastShadow = GeometryInstance3D.ShadowCastingSetting.Off,
            MaterialOverride = new StandardMaterial3D { AlbedoColor = new(1, 0.04f, 0.03f), ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded },
        });
    }

    static Transform3D Within(Node3D root, Node3D node)
    {
        var at = node.Transform;
        for (var up = node.GetParent() as Node3D; up is not null && up != root; up = up.GetParent() as Node3D) at = up.Transform * at;
        return at;
    }
}
