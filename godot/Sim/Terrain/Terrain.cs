namespace CityDriver.Sim.Terrain;

/// <summary>The road at one point. The normal is a unit vector in world axes, z up.</summary>
public readonly record struct Surface(double Height, double NormalX, double NormalY, double NormalZ, double Friction);

public interface ITerrain
{
    Surface Sample(double x, double y);
}

/// <summary>Level, dry tarmac.</summary>
public sealed class FlatTerrain : ITerrain
{
    public Surface Sample(double x, double y) => new(0, 0, 0, 1, 1);
}
