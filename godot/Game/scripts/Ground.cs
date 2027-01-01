using CityDriver.Sim.Terrain;
using Godot;

namespace CityDriver;

/// <summary>
/// Draws the ground the physics drives on. Tiles are made around the car as it goes, fine ones close to it and
/// coarser ones further off, with a sheet beyond them for the distance. Ramps and humps get their own meshes, so their edges are exact.
/// </summary>
public partial class Ground : Node3D
{
    const float Tile = 128, Fine = 2, Coarse = 8, View = 640;   // m
    const int FineRings = 1;                                    // tiles each way from the one under the car
    const float FarSize = 4096, FarStep = 32, FarDrop = 1.5f;
    const int TilesPerFrame = 2;

    [Export] public CarNode Car { get; set; } = null!;
    [Export] public Shader Shader { get; set; } = null!;

    readonly Dictionary<(int, int), (MeshInstance3D Mesh, float Step)> _tiles = [];
    readonly MeshInstance3D _far = new();
    ProvingGround _ground = null!;
    ShaderMaterial _tarmac = null!, _built = null!;
    (int, int)? _farAt;

    public override void _Ready()
    {
        PhysicsInterpolationMode = PhysicsInterpolationModeEnum.Off;
        _ground = Car.Ground;
        _tarmac = new() { Shader = Shader };
        _built = new() { Shader = Shader };
        _built.SetShaderParameter("base", new Color(0.30f, 0.17f, 0.07f));
        _built.SetShaderParameter("stripes", 1.0f);
        _far.CastShadow = GeometryInstance3D.ShadowCastingSetting.Off;
        AddChild(_far);
        foreach (var f in _ground.Features) AddChild(new MeshInstance3D { Mesh = Build(f), MaterialOverride = _built });
        AddChild(TrackMesh.Build(_ground.Tracks[0], _ground, TrackMesh.Fairground));
        AddChild(TrackMesh.Build(_ground.Tracks[1], _ground, TrackMesh.Timber));
        var concrete = new StandardMaterial3D { AlbedoColor = new(0.62f, 0.6f, 0.56f), Roughness = 0.9f };
        foreach (var b in _ground.Blocks)
            AddChild(new MeshInstance3D
            {
                Mesh = new BoxMesh { Size = new((float)b.Width, (float)b.Height, (float)b.Length) }, MaterialOverride = concrete,
                Transform = new(Axes.Attitude(b.Heading, 0, 0), Axes.ToGodot(b.X, b.Y, b.Base + b.Height / 2)),
            });
        Refresh(int.MaxValue);
    }

    public override void _Process(double delta) => Refresh(TilesPerFrame);

    void Refresh(int budget)
    {
        double x = Car.Vehicle.Body.X, y = Car.Vehicle.Body.Y;
        var far = ((int)Math.Round(x / 512), (int)Math.Round(y / 512));
        if (far != _farAt)
        {
            _farAt = far;
            _far.Mesh = Sheet(far.Item1 * 512 - FarSize / 2, far.Item2 * 512 - FarSize / 2, FarSize, FarStep, FarDrop);
            _far.MaterialOverride = _tarmac;
        }
        int reach = (int)(View / Tile), cx = (int)Math.Floor(x / Tile), cy = (int)Math.Floor(y / Tile);
        foreach (var (key, tile) in _tiles)
            if (Math.Abs(key.Item1 - cx) > reach + 1 || Math.Abs(key.Item2 - cy) > reach + 1) { tile.Mesh.QueueFree(); _tiles.Remove(key); }
        // The nearest first.
        for (int ring = 0; ring <= reach; ring++)
            for (int i = -ring; i <= ring; i++)
                for (int j = -ring; j <= ring; j += Math.Abs(i) == ring ? 1 : 2 * ring)
                {
                    var key = (cx + i, cy + j);
                    float step = ring <= FineRings ? Fine : Coarse;
                    bool made = _tiles.TryGetValue(key, out var old);
                    // One that was fine stays so until it is a ring further out, or driving along a border would remake it again and again.
                    if (made && (old.Step == step || ring == FineRings + 1)) continue;
                    if (budget-- <= 0) return;
                    // The hills are too gentle to shade one another.
                    var tile = new MeshInstance3D
                    {
                        Mesh = Sheet(key.Item1 * Tile, key.Item2 * Tile, Tile, step, 0), MaterialOverride = _tarmac,
                        CastShadow = GeometryInstance3D.ShadowCastingSetting.Off,
                    };
                    if (made) old.Mesh.QueueFree();
                    _tiles[key] = (tile, step);
                    AddChild(tile);
                }
    }

    /// <summary>A square of bare ground, its corner at x, y.</summary>
    ArrayMesh Sheet(double x, double y, float size, float step, float drop)
    {
        int n = (int)(size / step);
        double[] across = [.. Enumerable.Range(0, n + 1).Select(i => (double)i * step)];
        return Mesh(x, y, across, across, (px, py) => _ground.Base(px, py) - drop, 0.25);
    }

    ArrayMesh Build(Feature f)
    {
        // Points every 25 cm along, with one exactly on each sharp edge.
        double[] along = [.. Enumerable.Range(0, (int)(f.Length / 0.25) + 1).Select(i => i * 0.25).Concat(f.Edges).Append(f.Length).Distinct().Order()];
        double half = f.Width / 2, reach = f.Reach;
        double[] across = [.. Enumerable.Range(0, 9).Select(i => -reach + (reach - half) * i / 8).Append(0).Concat(Enumerable.Range(0, 9).Select(i => half + (reach - half) * i / 8))];
        return Mesh(f.X, f.Y, along, across, (px, py) => _ground.Height(px, py) + 0.003, 0.02);
    }

    static ArrayMesh Mesh(double x, double y, double[] along, double[] across, Func<double, double, double> height, double probe)
    {
        int columns = across.Length;
        var vertices = new Vector3[along.Length * columns];
        var normals = new Vector3[vertices.Length];
        Parallel.For(0, along.Length, i =>
        {
            for (int j = 0; j < columns; j++)
            {
                double px = x + along[i], py = y + across[j];
                vertices[i * columns + j] = Axes.ToGodot(px, py, height(px, py));
                double sx = (height(px + probe, py) - height(px - probe, py)) / (2 * probe), sy = (height(px, py + probe) - height(px, py - probe)) / (2 * probe);
                normals[i * columns + j] = Axes.ToGodot(-sx, -sy, 1).Normalized();
            }
        });
        var indices = new int[(along.Length - 1) * (columns - 1) * 6];
        int k = 0;
        for (int i = 0; i + 1 < along.Length; i++)
            for (int j = 0; j + 1 < columns; j++)
            {
                int a = i * columns + j, b = a + 1, c = a + columns, d = c + 1;
                indices[k++] = a; indices[k++] = b; indices[k++] = c;
                indices[k++] = b; indices[k++] = d; indices[k++] = c;
            }
        var arrays = new Godot.Collections.Array();
        arrays.Resize((int)Godot.Mesh.ArrayType.Max);
        arrays[(int)Godot.Mesh.ArrayType.Vertex] = vertices;
        arrays[(int)Godot.Mesh.ArrayType.Normal] = normals;
        arrays[(int)Godot.Mesh.ArrayType.Index] = indices;
        var mesh = new ArrayMesh();
        mesh.AddSurfaceFromArrays(Godot.Mesh.PrimitiveType.Triangles, arrays);
        return mesh;
    }
}
