using Godot;

namespace CityDriver;

/// <summary>Where a tailpipe ends, in the model's own axes: left, up, forward. Out is the way it points, straight back if left out.</summary>
public sealed record TailpipeSpec(float[] At, float[]? Out = null);

/// <summary>A flame from each tailpipe when unburnt fuel goes off in the exhaust. The louder the pop, the bigger the flame.</summary>
public partial class ExhaustFlames : Node3D
{
    const double Life = 0.11;                       // s, of an average flame
    const float Faintest = 0.28f, Loudest = 0.75f;  // pops, as the sound rates them

    static readonly ArrayMesh Spindle = Shape();
    static readonly StandardMaterial3D Outer = Glow(new(1, 0.36f, 0.05f, 0.8f)), Inner = Glow(new(1, 0.88f, 0.5f));

    readonly List<Node3D> _flames = [];
    readonly List<(float Length, float Width)> _sizes = [];
    readonly OmniLight3D _light = new() { LightColor = new(1, 0.5f, 0.15f), OmniRange = 3.5f, Visible = false };
    double _left, _life = 1;
    float _size;

    /// <summary>Pops shown since this car was loaded.</summary>
    public int Count { get; private set; }

    public ExhaustFlames() { } // Godot needs this to load the script

    /// <param name="model">The model's place on the car.</param>
    public ExhaustFlames(IReadOnlyList<TailpipeSpec> pipes, Transform3D model)
    {
        Name = "ExhaustFlames";
        var middle = Vector3.Zero;
        foreach (var pipe in pipes)
        {
            var at = model * new Vector3(pipe.At[0], pipe.At[1], pipe.At[2]);
            var away = (model.Basis * (pipe.Out is { } o ? new(o[0], o[1], o[2]) : Vector3.Forward)).Normalized();
            var flame = new Node3D { Visible = false, Transform = new(Basis.LookingAt(-away, Vector3.Up), at) };
            flame.AddChild(new MeshInstance3D { Mesh = Spindle, MaterialOverride = Outer, CastShadow = GeometryInstance3D.ShadowCastingSetting.Off });
            flame.AddChild(new MeshInstance3D { Mesh = Spindle, MaterialOverride = Inner, CastShadow = GeometryInstance3D.ShadowCastingSetting.Off, Scale = new(0.55f, 0.55f, 0.6f) });
            AddChild(flame);
            _flames.Add(flame);
            _sizes.Add(default);
            middle += (at + away * 0.3f) / pipes.Count;
        }
        _light.Position = middle;
        AddChild(_light);
    }

    /// <param name="force">How hard it popped, as the sound rates it.</param>
    public void Fire(float force)
    {
        Count++;
        _size = Mathf.Clamp((force - Faintest) / (Loudest - Faintest), 0, 1);
        _left = _life = Life * (0.8 + 0.6 * _size);
        for (int i = 0; i < _flames.Count; i++)
        {
            float luck = (float)GD.RandRange(0.7, 1.15);
            _sizes[i] = (Mathf.Lerp(0.14f, 0.75f, _size) * luck, Mathf.Lerp(0.035f, 0.085f, _size) * (float)GD.RandRange(0.85, 1.15));
            _flames[i].RotateObjectLocal(Vector3.Back, (float)GD.RandRange(0, Mathf.Tau));
        }
        // Full size at once, without waiting for the next tick or growing into it.
        Show(1);
        foreach (var flame in _flames) flame.ResetPhysicsInterpolation();
    }

    public override void _PhysicsProcess(double delta)
    {
        if (_left <= 0) return;
        _left -= delta;
        // Holds for a moment, then dies away.
        Show(Mathf.Min((float)(_left / _life) / 0.8f, 1));
    }

    void Show(float strength)
    {
        bool burning = strength > 0;
        strength = Mathf.Max(strength, 0.01f);
        for (int i = 0; i < _flames.Count; i++)
        {
            _flames[i].Visible = burning;
            var (length, width) = _sizes[i];
            _flames[i].Scale = new(width * Mathf.Sqrt(strength), width * Mathf.Sqrt(strength), length * strength);
        }
        _light.Visible = burning;
        _light.LightEnergy = 4 * (0.3f + _size) * strength;
    }

    // Six-sided, pointed at the far end, 1 m long with a radius of 1 m.
    static ArrayMesh Shape()
    {
        const int Sides = 6;
        (float Z, float Radius)[] rings = [(0, 0.5f), (0.25f, 1), (0.6f, 0.6f), (1, 0)];
        var surface = new SurfaceTool();
        surface.Begin(Mesh.PrimitiveType.Triangles);
        Vector3 At(int ring, int side) => new(rings[ring].Radius * Mathf.Cos(Mathf.Tau * side / Sides), rings[ring].Radius * Mathf.Sin(Mathf.Tau * side / Sides), rings[ring].Z);
        for (int r = 0; r + 1 < rings.Length; r++)
            for (int s = 0; s < Sides; s++)
                foreach (var p in new[] { At(r, s), At(r + 1, s), At(r + 1, s + 1), At(r, s), At(r + 1, s + 1), At(r, s + 1) }) surface.AddVertex(p);
        return surface.Commit();
    }

    static StandardMaterial3D Glow(Color colour) => new()
    {
        AlbedoColor = colour, ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded, CullMode = BaseMaterial3D.CullModeEnum.Disabled,
        Transparency = colour.A < 1 ? BaseMaterial3D.TransparencyEnum.Alpha : BaseMaterial3D.TransparencyEnum.Disabled,
    };
}
