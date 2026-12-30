using CityDriver.Sim;
using Godot;

namespace CityDriver;

/// <summary>A wheel: a rigid rim that spins inside a tyre that deforms.</summary>
public partial class WheelNode : Node3D
{
    readonly Vehicle _vehicle = null!;
    readonly Wheel _wheel = null!;
    readonly TyreMesh _tyre = null!;
    readonly Node3D _rim = null!;
    double _spin;

    public WheelNode() { } // Godot needs this to load the script

    public WheelNode(Vehicle vehicle, Wheel wheel)
    {
        (_vehicle, _wheel) = (vehicle, wheel);
        _tyre = new TyreMesh(wheel.Tyre);
        _rim = BuildRim((float)wheel.Tyre.RimRadius, (float)wheel.Tyre.Size.Width, wheel.IsLeft ? -1 : 1);
        AddChild(_tyre);
        AddChild(_rim);
    }

    double Lean => _wheel.Tyre.Spec.StaticCamber * (_wheel.IsLeft ? 1 : -1) - _wheel.Tyre.Spec.CamberGain * _vehicle.Chassis.Roll;

    public void Pose()
    {
        // Positive lean tips the axle's left end up, which is the same sense as body roll.
        Transform = new(Axes.Attitude(_wheel.SteerAngle, Lean, 0), Axes.ToGodot(_wheel.X, _wheel.Y, _vehicle.Chassis.HubHeight(_wheel.Index)));
        _spin = Mathf.PosMod(_spin + _wheel.Omega / Engine.PhysicsTicksPerSecond, Mathf.Tau);
        _rim.Basis = new Basis(Vector3.Right, (float)-_spin);
    }

    public override void _Process(double delta)
    {
        var (x, y) = _vehicle.Body.ToWorld(_wheel.X, _wheel.Y);
        double clearance = _vehicle.Chassis.HubHeight(_wheel.Index) - _vehicle.Terrain.Sample(x, y).Height;
        _tyre.Deform((float)clearance, (float)Lean, _wheel.Contact.PatchShift);
    }

    static Node3D BuildRim(float radius, float width, int outside)
    {
        var rim = new Node3D();
        var alloy = new StandardMaterial3D { AlbedoColor = new(0.62f, 0.64f, 0.67f), Metallic = 0.7f, Roughness = 0.35f, CullMode = BaseMaterial3D.CullModeEnum.Disabled };
        var steel = new StandardMaterial3D { AlbedoColor = new(0.2f, 0.2f, 0.21f), Metallic = 0.6f, Roughness = 0.5f };
        var acrossAxle = new Basis(Vector3.Back, Mathf.Pi / 2);
        void Add(Mesh mesh, Material material, Basis basis, Vector3 at) =>
            rim.AddChild(new MeshInstance3D { Mesh = mesh, MaterialOverride = material, Transform = new(basis, at) });

        Add(new CylinderMesh { TopRadius = radius, BottomRadius = radius, Height = width, CapTop = false, CapBottom = false, RadialSegments = 40 }, alloy, acrossAxle, Vector3.Zero);
        Add(new CylinderMesh { TopRadius = radius * 0.68f, BottomRadius = radius * 0.68f, Height = 0.03f }, steel, acrossAxle, Vector3.Zero);
        float face = outside * width * 0.34f;
        Add(new CylinderMesh { TopRadius = radius * 0.22f, BottomRadius = radius * 0.22f, Height = 0.05f }, alloy, acrossAxle, new(face, 0, 0));
        for (int i = 0; i < 5; i++)
        {
            var turn = new Basis(Vector3.Right, Mathf.Tau * i / 5);
            Add(new BoxMesh { Size = new(0.035f, radius * 0.98f, radius * 0.2f) }, alloy, turn, new Vector3(face, 0, 0) + turn * new Vector3(0, radius * 0.5f, 0));
        }
        return rim;
    }
}
