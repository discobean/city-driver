using CityDriver.Sim;
using CityDriver.Sim.Tyres;
using Godot;

namespace CityDriver;

/// <summary>
/// Rubber left on the road. Each strip across a tyre leaves its own mark while it slides, as dark as
/// the load on it, so a leaning tyre marks with one edge and a wheel in the air marks nothing.
/// </summary>
public partial class SkidMarks : Node3D
{
    const int Blocks = 16, BlockSize = 4096;      // the oldest block is recycled when all are full
    const double FirstMark = 2, FullMark = 14;    // m/s of sliding at normal load
    const double MinDarkness = 0.12, Opacity = 0.45;
    const double Overlap = 0.5, StandingInterval = 0.1; // share of a print; s
    const double Above = 0.3;                     // m over the tyre's footprint, to look down for the road
    const float Height = 0.012f;                  // clear of the drawn ground, which is only nearly the real one

    [Export] public CarNode Car { get; set; } = null!;

    struct Trail { public bool Active; public double X, Y, Travelled, Waited; }

    readonly MultiMesh[] _blocks = new MultiMesh[Blocks];
    Trail[,] _trails = new Trail[0, 0];
    int _next;

    public override void _Ready()
    {
        PhysicsInterpolationMode = PhysicsInterpolationModeEnum.Off;
        var material = new StandardMaterial3D
        {
            ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded, VertexColorUseAsAlbedo = true,
            Transparency = BaseMaterial3D.TransparencyEnum.Alpha, DepthDrawMode = BaseMaterial3D.DepthDrawModeEnum.Disabled,
        };
        var print = new PlaneMesh { Size = Vector2.One, Material = material };
        for (int i = 0; i < Blocks; i++)
        {
            _blocks[i] = new MultiMesh { TransformFormat = MultiMesh.TransformFormatEnum.Transform3D, UseColors = true, Mesh = print, InstanceCount = BlockSize, VisibleInstanceCount = 0,
                CustomAabb = new(Vector3.One * -1e5f, Vector3.One * 2e5f) };
            AddChild(new MultiMeshInstance3D { Multimesh = _blocks[i], CastShadow = GeometryInstance3D.ShadowCastingSetting.Off });
        }
        _trails = new Trail[Car.Vehicle.Wheels.Count, Tyre.Strips];
        Car.Ticked += Lay;
        Car.WasReset += Clear;
    }

    public int Count => _blocks.Sum(b => b.VisibleInstanceCount);

    void Clear()
    {
        foreach (var b in _blocks) b.VisibleInstanceCount = 0;
        Array.Clear(_trails);
        _next = 0;
    }

    void Lay()
    {
        var car = Car.Vehicle;
        double normalLoad = car.Spec.Mass * Sim.SimMath.Gravity / car.Wheels.Count, dt = 1.0 / Engine.PhysicsTicksPerSecond;
        foreach (var w in car.Wheels)
        {
            double slide = w.Contact.SlidePower / normalLoad;
            // Only the ground takes marks, not walls or kerbs.
            if (slide < FirstMark || Math.Abs(w.Patch.Point.Z - Car.Ground.Under(w.Patch.Point + Vec3.Up * Above).Height) > 0.05)
            {
                for (int i = 0; i < Tyre.Strips; i++) _trails[w.Index, i] = default;
                continue;
            }
            double darkness = Math.Clamp((slide - FirstMark) / (FullMark - FirstMark), MinDarkness, 1);
            double heading = Math.Atan2(w.Patch.Along.Y, w.Patch.Along.X), sin = Math.Sin(heading), cos = Math.Cos(heading);
            double length = w.Contact.Shape.PatchLength, width = w.Contact.Shape.PatchWidth / Tyre.Strips;
            double hubX = w.Patch.Point.X, hubY = w.Patch.Point.Y;
            for (int i = 0; i < Tyre.Strips; i++)
            {
                ref var trail = ref _trails[w.Index, i];
                double share = w.Contact.StripLoads[i] * Tyre.Strips / w.Contact.Load;
                if (share <= 0) { trail = default; continue; }
                double offset = (i - (Tyre.Strips - 1) / 2) * width, x = hubX - sin * offset, y = hubY + cos * offset;
                double alpha = Math.Min(1, darkness * share) * Opacity;
                if (!trail.Active)
                {
                    Print(x, y, w.Patch.Point.Z, heading, length, width, alpha);
                    trail = new() { Active = true, X = x, Y = y };
                    continue;
                }
                // Space the prints by their size along the direction of travel, so marks are equally
                // dark whether the tyre slides forwards or sideways.
                double dx = x - trail.X, dy = y - trail.Y, distance = Math.Sqrt(dx * dx + dy * dy);
                double extent = distance > 1e-9 ? (Math.Abs(dx * cos + dy * sin) * length + Math.Abs(dy * cos - dx * sin) * width) / distance : length;
                double spacing = Overlap * extent, at = spacing - trail.Travelled;
                for (; at <= distance; at += spacing)
                {
                    double t = Math.Max(0, at) / distance;
                    Print(trail.X + dx * t, trail.Y + dy * t, w.Patch.Point.Z, heading, length, width, alpha);
                    trail.Waited = 0;
                }
                trail.Travelled = spacing - (at - distance);
                trail.X = x;
                trail.Y = y;
                // A burnout on the spot keeps darkening the same place.
                trail.Waited += dt;
                if (trail.Waited >= StandingInterval) { Print(x, y, w.Patch.Point.Z, heading, length, width, alpha); trail.Waited = 0; }
            }
        }
    }

    void Print(double x, double y, double z, double heading, double length, double width, double alpha)
    {
        var block = _blocks[_next / BlockSize];
        int i = _next % BlockSize;
        if (i == 0) block.VisibleInstanceCount = 0;
        var road = Car.Ground.Under(new(x, y, z + Above));
        double sin = Math.Sin(heading), cos = Math.Cos(heading);
        double climb = -Math.Asin(road.NormalX * cos + road.NormalY * sin), bank = Math.Asin(road.NormalX * sin - road.NormalY * cos);
        var basis = Axes.Attitude(heading, bank, climb) * Basis.FromScale(new((float)width, 1, (float)length));
        block.SetInstanceTransform(i, new(basis, Axes.ToGodot(x, y, road.Height + Height)));
        block.SetInstanceColor(i, new(0.01f, 0.01f, 0.01f, (float)alpha));
        block.VisibleInstanceCount = i + 1;
        _next = (_next + 1) % (Blocks * BlockSize);
    }
}
