namespace CityDriver.Sim;

/// <summary>A direction or position in space. World axes: x and y horizontal, z up. Car axes: x forward, y left, z up.</summary>
public readonly record struct Vec3(double X, double Y, double Z)
{
    public static readonly Vec3 Zero = new(0, 0, 0), Up = new(0, 0, 1);

    public static Vec3 operator +(Vec3 a, Vec3 b) => new(a.X + b.X, a.Y + b.Y, a.Z + b.Z);
    public static Vec3 operator -(Vec3 a, Vec3 b) => new(a.X - b.X, a.Y - b.Y, a.Z - b.Z);
    public static Vec3 operator -(Vec3 a) => new(-a.X, -a.Y, -a.Z);
    public static Vec3 operator *(Vec3 a, double k) => new(a.X * k, a.Y * k, a.Z * k);
    public static Vec3 operator *(double k, Vec3 a) => a * k;
    public static Vec3 operator /(Vec3 a, double k) => a * (1 / k);

    public double Dot(Vec3 b) => X * b.X + Y * b.Y + Z * b.Z;
    public Vec3 Cross(Vec3 b) => new(Y * b.Z - Z * b.Y, Z * b.X - X * b.Z, X * b.Y - Y * b.X);
    public double Length => Math.Sqrt(Dot(this));
    public Vec3 Normalized => Length is > 0 and var l ? this / l : Zero;
    /// <summary>What is left after removing the part along a unit vector.</summary>
    public Vec3 Without(Vec3 unit) => this - unit * Dot(unit);
}

/// <summary>Which way something faces: a unit quaternion turning its own axes into the world's.</summary>
public readonly record struct Orientation(double W, double X, double Y, double Z)
{
    public static readonly Orientation Level = new(1, 0, 0, 0);

    public static Orientation About(Vec3 unit, double angle)
    {
        double s = Math.Sin(angle / 2);
        return new(Math.Cos(angle / 2), unit.X * s, unit.Y * s, unit.Z * s);
    }

    /// <summary>Facing along a heading, standing on ground with this normal.</summary>
    public static Orientation On(Vec3 normal, double heading)
    {
        var axis = Vec3.Up.Cross(normal);
        double sin = axis.Length;
        var tilt = sin > 1e-12 ? About(axis / sin, Math.Atan2(sin, normal.Z)) : Level;
        return tilt * About(Vec3.Up, heading);
    }

    public static Orientation operator *(Orientation a, Orientation b) => new(
        a.W * b.W - a.X * b.X - a.Y * b.Y - a.Z * b.Z, a.W * b.X + a.X * b.W + a.Y * b.Z - a.Z * b.Y,
        a.W * b.Y - a.X * b.Z + a.Y * b.W + a.Z * b.X, a.W * b.Z + a.X * b.Y - a.Y * b.X + a.Z * b.W);

    public Vec3 Forward => new(1 - 2 * (Y * Y + Z * Z), 2 * (X * Y + W * Z), 2 * (X * Z - W * Y));
    public Vec3 Left => new(2 * (X * Y - W * Z), 1 - 2 * (X * X + Z * Z), 2 * (Y * Z + W * X));
    public Vec3 Up => new(2 * (X * Z + W * Y), 2 * (Y * Z - W * X), 1 - 2 * (X * X + Y * Y));

    /// <summary>Turned by a rotation speed given in its own axes, rad/s, for a time.</summary>
    public Orientation Turned(Vec3 spin, double time)
    {
        double angle = spin.Length * time;
        if (angle < 1e-15) return this;
        var q = this * About(spin.Normalized, angle);
        double n = 1 / Math.Sqrt(q.W * q.W + q.X * q.X + q.Y * q.Y + q.Z * q.Z);
        return new(q.W * n, q.X * n, q.Y * n, q.Z * n);
    }
}
