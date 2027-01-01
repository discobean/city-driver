using System.Text.Json;
using CityDriver.Sim.Chassis;
using CityDriver.Sim.Driveline;
using CityDriver.Sim.Drivetrain;
using CityDriver.Sim.Powerplant;
using CityDriver.Sim.Transmission;
using CityDriver.Sim.Tyres;

namespace CityDriver.Sim.Cars;

/// <summary>
/// A car file. Swappable parts carry a "type" naming which implementation to build; the rest of
/// that block is the part's own settings.
/// </summary>
public sealed record CarSpec
{
    public required string Name { get; init; }
    public required BodySpec Body { get; init; }
    /// <summary>The whole drivetrain in one block, or else the next three separately.</summary>
    public JsonElement? Drivetrain { get; init; }
    public JsonElement Powerplant { get; init; }
    public JsonElement Transmission { get; init; }
    public JsonElement Driveline { get; init; }
    public required JsonElement Chassis { get; init; }
    public required SteeringSpec Steering { get; init; }
    public required BrakeSpec Brakes { get; init; }
    public required AerodynamicsSpec Aerodynamics { get; init; }
    public AidsSpec? Aids { get; init; }
    public required TyreSpec FrontTyres { get; init; }
    public required TyreSpec RearTyres { get; init; }
    /// <summary>Appearance settings. The physics never reads them.</summary>
    public JsonElement Visual { get; init; }

    public static CarSpec Parse(string json) => JsonSerializer.Deserialize<CarSpec>(json, CarFactory.Json)
        ?? throw new JsonException("The car file is empty.");
}

/// <summary>Turns a car file into a car. Register a new kind of part by adding it to a table here.</summary>
public static class CarFactory
{
    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        ReadCommentHandling = JsonCommentHandling.Skip,
        AllowTrailingCommas = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter(JsonNamingPolicy.CamelCase) },
    };

    public static readonly Dictionary<string, Func<JsonElement, BodySpec, IReadOnlyList<Wheel>, bool, IDrivetrain>> Drivetrains = new()
    {
        ["revforge"] = (s, body, w, manual) => Revforge(manual ? Read<RevforgeSpec>(s) with { Manual = true } : Read<RevforgeSpec>(s), body, w),
    };

    public static readonly Dictionary<string, Func<JsonElement, IPowerplant>> Powerplants = new()
    {
        ["combustion"] = s => new CombustionEngine(Read<CombustionEngineSpec>(s)),
    };

    public static readonly Dictionary<string, Func<JsonElement, ITransmission>> Transmissions = new()
    {
        ["torque-converter-automatic"] = s => new TorqueConverterAutomatic(Read<AutomaticSpec>(s)),
    };

    public static readonly Dictionary<string, Func<JsonElement, IReadOnlyList<Wheel>, IDriveline>> Drivelines = new()
    {
        ["rear-wheel-drive"] = (s, w) => new SingleAxleDriveline(w[2], w[3], Read<DifferentialSpec>(s)),
        ["front-wheel-drive"] = (s, w) => new SingleAxleDriveline(w[0], w[1], Read<DifferentialSpec>(s)),
    };

    public static readonly Dictionary<string, Func<JsonElement, BodySpec, IReadOnlyList<Wheel>, ISuspension>> Suspensions = new()
    {
        ["quarter-car"] = (s, body, w) => new Suspension(Read<SuspensionSpec>(s), body, w),
    };

    public static Vehicle Build(CarSpec car)
    {
        var b = car.Body;
        Wheel[] wheels =
        [
            new(0, true, true, b.CgToFrontAxle, b.FrontTrack / 2, new(car.FrontTyres)),
            new(1, true, false, b.CgToFrontAxle, -b.FrontTrack / 2, new(car.FrontTyres)),
            new(2, false, true, -b.CgToRearAxle, b.RearTrack / 2, new(car.RearTyres)),
            new(3, false, false, -b.CgToRearAxle, -b.RearTrack / 2, new(car.RearTyres)),
        ];
        return new(b, Drivetrain(car, wheels), Find(Suspensions, car.Chassis, "chassis")(car.Chassis, b, wheels),
            new(car.Steering, b.WheelBase, b.FrontTrack), new(car.Brakes), new(car.Aerodynamics), wheels, car.Aids);
    }

    /// <summary>The car's own drivetrain, fitted to these wheels.</summary>
    /// <param name="manual">The driver changes gear, where the drivetrain allows it.</param>
    public static IDrivetrain Drivetrain(CarSpec car, IReadOnlyList<Wheel> wheels, bool manual = false) => car.Drivetrain is { } whole
        ? Find(Drivetrains, whole, "drivetrain")(whole, car.Body, wheels, manual)
        : new AssembledDrivetrain(
            Find(Powerplants, car.Powerplant, "powerplant")(car.Powerplant),
            Find(Transmissions, car.Transmission, "transmission")(car.Transmission),
            Find(Drivelines, car.Driveline, "driveline")(car.Driveline, wheels), wheels);

    /// <summary>A Revforge drivetrain to fit to this body and these wheels.</summary>
    public static RevforgeDrivetrain Revforge(RevforgeSpec spec, BodySpec body, IReadOnlyList<Wheel> wheels) =>
        new(spec, wheels, body.Mass, (body.CgToFrontBumper - body.CgToRearBumper) / 2);

    static T Read<T>(JsonElement settings) => settings.Deserialize<T>(Json)!;

    static T Find<T>(Dictionary<string, T> table, JsonElement part, string kind)
    {
        string type = part.GetProperty("type").GetString() ?? "";
        return table.TryGetValue(type, out var make) ? make
            : throw new ArgumentException($"Unknown {kind} '{type}'. Known: {string.Join(", ", table.Keys)}.");
    }
}
