using Godot;

namespace CityDriver;

/// <summary>
/// The only place that converts between the physics axes (x forward, y left, z up, in metres) and
/// Godot's (-z forward, -x left, y up).
/// </summary>
public static class Axes
{
    public static Vector3 ToGodot(double forward, double left, double up) => new((float)-left, (float)up, (float)-forward);

    /// <summary>Attitude of the body. Positive roll raises the left side, positive pitch the nose.</summary>
    public static Basis Attitude(double heading, double roll, double pitch) =>
        new Basis(Vector3.Up, (float)heading) * new Basis(Vector3.Back, (float)-roll) * new Basis(Vector3.Right, (float)pitch);
}
