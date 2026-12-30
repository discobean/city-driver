using CityDriver.Sim;
using Godot;

namespace CityDriver;

/// <summary>The beam of a solid axle, with its differential, reaching from one wheel to the other.</summary>
public partial class AxleNode : Node3D
{
    readonly Wheel _left = null!, _right = null!;

    public AxleNode() { } // Godot needs this to load the script

    public AxleNode(Wheel left, Wheel right)
    {
        (_left, _right) = (left, right);
        var iron = new StandardMaterial3D { AlbedoColor = new(0.13f, 0.13f, 0.14f), Metallic = 0.3f, Roughness = 0.7f };
        float length = (float)(left.Y - right.Y - left.Tyre.Size.Width * 0.6);
        AddChild(new MeshInstance3D { Mesh = new CylinderMesh { TopRadius = 0.045f, BottomRadius = 0.045f, Height = length, RadialSegments = 10 }, MaterialOverride = iron, Basis = new(Vector3.Back, Mathf.Pi / 2) });
        AddChild(new MeshInstance3D { Mesh = new SphereMesh { Radius = 0.15f, Height = 0.3f, RadialSegments = 10, Rings = 5 }, MaterialOverride = iron });
    }

    public void Pose()
    {
        Vec3 l = _left.Hub, r = _right.Hub, across = (l - r).Normalized;
        var forward = across.Cross(Vec3.Up).Normalized;
        Transform = new(Axes.Facing(forward, forward.Cross(across)), Axes.ToGodot((l + r) * 0.5));
    }
}
