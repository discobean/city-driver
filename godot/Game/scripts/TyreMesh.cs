using CityDriver.Sim.Tyres;
using Godot;

namespace CityDriver;

/// <summary>
/// A tyre reshaped every frame from the physics: it flattens on the road, leans, and its contact patch
/// is dragged sideways or lengthways by the same carcass stretch that produces the grip.
/// </summary>
public partial class TyreMesh : MeshInstance3D
{
    const int Around = 56, TreadSteps = 10, ShoulderSteps = 4;

    readonly record struct ProfilePoint(float Across, float Radius, float Freedom); // freedom: 0 on the rim, 1 on the tread

    readonly ProfilePoint[] _profile = [];
    readonly Vector3[] _vertices = [], _normals = [];
    readonly int[] _indices = [];
    readonly ArrayMesh _mesh = new();
    readonly StandardMaterial3D _rubber = new() { AlbedoColor = new(0.045f, 0.045f, 0.05f), Roughness = 0.9f, CullMode = BaseMaterial3D.CullModeEnum.Disabled };

    public TyreMesh() { } // Godot needs this to load the script

    public TyreMesh(Tyre tyre)
    {
        _profile = Profile(tyre);
        int columns = _profile.Length;
        _vertices = new Vector3[(Around + 1) * columns];
        _normals = new Vector3[_vertices.Length];
        var indices = new List<int>();
        for (int i = 0; i < Around; i++)
            for (int j = 0; j < columns - 1; j++)
            {
                int a = i * columns + j, b = a + columns;
                indices.AddRange([a, a + 1, b, b, a + 1, b + 1]);
            }
        _indices = [.. indices];
        Mesh = _mesh;
        Deform((float)tyre.Radius, 0, (0, 0));
    }

    // Cross-section from one rim edge, over the curved tread, to the other.
    static ProfilePoint[] Profile(Tyre tyre)
    {
        float radius = (float)tyre.Radius, rim = (float)tyre.RimRadius, half = (float)tyre.Size.Width / 2, crown = (float)tyre.CrownRadius;
        float tread = half * (float)TyreCompound.TreadShare, shoulder = half - tread;
        float Sag(float x) => crown - Mathf.Sqrt(crown * crown - x * x);
        float edge = radius - Sag(tread);
        var points = new List<ProfilePoint>();
        void Add(float across, float r) => points.Add(new(across, r, Mathf.Clamp((r - rim) / (radius - rim), 0, 1)));
        void Shoulder(int side, int k)
        {
            float a = Mathf.Pi / 2 * k / ShoulderSteps;
            Add(side * (tread + shoulder * Mathf.Sin(a)), edge - shoulder * (1 - Mathf.Cos(a)));
        }
        Add(-half * 0.92f, rim);
        for (int k = ShoulderSteps; k >= 1; k--) Shoulder(-1, k);
        for (int k = 0; k <= TreadSteps; k++) { float x = -tread + 2 * tread * k / TreadSteps; Add(x, radius - Sag(x)); }
        for (int k = 1; k <= ShoulderSteps; k++) Shoulder(1, k);
        Add(half * 0.92f, rim);
        return [.. points];
    }

    /// <param name="hubHeight">Height of the wheel's centre above the road, m.</param>
    /// <param name="lean">Camber, rad. Positive raises the axle's left end.</param>
    /// <param name="shift">Movement of the contact patch relative to the rim, m.</param>
    public void Deform(float hubHeight, float lean, (double Forward, double Left) shift)
    {
        float cos = Mathf.Cos(lean), sin = Mathf.Sin(lean);
        int v = 0;
        for (int i = 0; i <= Around; i++)
        {
            float angle = Mathf.Tau * i / Around, up = -Mathf.Cos(angle), along = Mathf.Sin(angle);
            float nearRoad = Mathf.Max(0, -up);
            nearRoad *= nearRoad * nearRoad;
            foreach (var p in _profile)
            {
                float pull = nearRoad * p.Freedom, across = p.Across - (float)shift.Left * pull;
                // The road, seen from the leaning wheel. Rubber cannot go below it.
                float road = (-hubHeight + across * sin) / cos, y = up * p.Radius;
                if (p.Freedom > 0) y = Mathf.Max(y, road);
                _vertices[v++] = new(across, y, along * p.Radius - (float)shift.Forward * pull);
            }
        }
        Array.Clear(_normals);
        for (int i = 0; i < _indices.Length; i += 3)
        {
            int a = _indices[i], b = _indices[i + 1], c = _indices[i + 2];
            var n = (_vertices[c] - _vertices[a]).Cross(_vertices[b] - _vertices[a]);
            _normals[a] += n; _normals[b] += n; _normals[c] += n;
        }
        int columns = _profile.Length, last = Around * columns;
        for (int j = 0; j < columns; j++) _normals[j] = _normals[last + j] = _normals[j] + _normals[last + j];
        for (int i = 0; i < _normals.Length; i++) _normals[i] = _normals[i].Normalized();

        var arrays = new Godot.Collections.Array();
        arrays.Resize((int)Mesh.ArrayType.Max);
        arrays[(int)Mesh.ArrayType.Vertex] = _vertices;
        arrays[(int)Mesh.ArrayType.Normal] = _normals;
        arrays[(int)Mesh.ArrayType.Index] = _indices;
        _mesh.ClearSurfaces();
        _mesh.AddSurfaceFromArrays(Mesh.PrimitiveType.Triangles, arrays);
        _mesh.SurfaceSetMaterial(0, _rubber);
    }
}
