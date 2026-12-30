namespace CityDriver.Sim.Terrain;

/// <summary>A solid concrete box that does not move: a wall or a kerb.</summary>
/// <param name="X">Middle of its base.</param>
/// <param name="Heading">Direction of its length, rad to the left of world x.</param>
public sealed record Block(double X, double Y, double Heading, double Length, double Width, double Height, double Base = 0)
{
    public Vec3 Along { get; } = new(Math.Cos(Heading), Math.Sin(Heading), 0);
    public Vec3 Across { get; } = new(-Math.Sin(Heading), Math.Cos(Heading), 0);
    /// <summary>No part of it is further than this from its middle.</summary>
    public double Reach { get; } = Math.Sqrt(Length * Length + Width * Width) / 2;

    /// <summary>In its own axes: along, across, and above its base.</summary>
    public Vec3 ToLocal(Vec3 world)
    {
        var d = world - new Vec3(X, Y, Base);
        return new(d.Dot(Along), d.Dot(Across), d.Z);
    }

    Vec3 ToWorldDirection(Vec3 v) => Along * v.X + Across * v.Y + Vec3.Up * v.Z;

    /// <summary>
    /// How far a point is outside, and which way leads away from the block. Negative inside, where the
    /// way out is through the nearest side or the top.
    /// </summary>
    public (double Distance, Vec3 Away) Outside(Vec3 world)
    {
        var p = ToLocal(world);
        double x = Math.Abs(p.X) - Length / 2, y = Math.Abs(p.Y) - Width / 2, z = p.Z - Height;
        var gap = new Vec3(Math.Max(x, 0) * Math.Sign(p.X), Math.Max(y, 0) * Math.Sign(p.Y), Math.Max(z, 0));
        double distance = gap.Length;
        if (distance > 0) return (distance, ToWorldDirection(gap / distance));
        if (z >= x && z >= y) return (z, Vec3.Up);
        return x >= y ? (x, Along * (p.X < 0 ? -1 : 1)) : (y, Across * (p.Y < 0 ? -1 : 1));
    }
}
