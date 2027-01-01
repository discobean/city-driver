namespace CityDriver.Sim.Terrain;

/// <summary>The road at one point. The normal is a unit vector in world axes, z up.</summary>
public readonly record struct Surface(double Height, double NormalX, double NormalY, double NormalZ, double Friction)
{
    public Vec3 Normal => new(NormalX, NormalY, NormalZ);
}

public interface ITerrain
{
    /// <summary>The ground, below anything raised above it.</summary>
    Surface Sample(double x, double y);
    /// <summary>Of the highest road here, to stand a car on.</summary>
    double HeightAt(double x, double y) => Sample(x, y).Height;
    /// <summary>What this point would fall on, or has sunk into: a raised road, or the ground.</summary>
    Surface Under(Vec3 at) => Sample(at.X, at.Y);
    /// <summary>Only its height, which is all that most points of a car need.</summary>
    double HeightUnder(Vec3 at) => Under(at).Height;
    /// <summary>Raised roads above the ground.</summary>
    IReadOnlyList<StuntTrack> Tracks => [];
    /// <summary>Solid things standing on it.</summary>
    IReadOnlyList<Block> Blocks => [];
}

/// <summary>Level, dry tarmac.</summary>
public sealed class FlatTerrain : ITerrain
{
    public Surface Sample(double x, double y) => new(0, 0, 0, 1, 1);
}
