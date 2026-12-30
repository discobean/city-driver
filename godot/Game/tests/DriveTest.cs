using Godot;

namespace CityDriver;

/// <summary>
/// Drives the real game through a fixed routine, checks the result and saves pictures.
/// Run: godot-mono --path godot/Game res://tests/drive_test.tscn -- output-folder
/// </summary>
public partial class DriveTest : Node
{
    // Seconds, keys held down, and the name of a picture to take at the end.
    static readonly (double Seconds, Key[] Keys, string Picture)[] Routine =
    [
        (1.5, [], "1-start"),
        (3, [Key.W], "2-launch"),
        (0.8, [Key.A], "3-left"),
        (1.2, [Key.A, Key.Space], "4-handbrake"),
        (4, [Key.S], "5-stopped"),
    ];

    CarNode _car = null!;
    string _folder = "";

    public override async void _Ready()
    {
        _folder = OS.GetCmdlineUserArgs().FirstOrDefault() ?? "";
        _car = GetNode<CarNode>("Main/Car");
        double turned = 0;
        foreach (var (seconds, keys, picture) in Routine)
        {
            foreach (var key in keys) Press(key, true);
            for (int i = 0; i < seconds * Engine.PhysicsTicksPerSecond; i++) await ToSignal(GetTree(), SceneTree.SignalName.PhysicsFrame);
            // Stay on the brake at the end, or the car creeps away in Drive.
            if (picture != "5-stopped") foreach (var key in keys) Press(key, false);
            if (picture == "3-left") turned = _car.Vehicle.Body.Heading;
            await Save(picture);
            var b = _car.Vehicle.Body;
            GD.Print($"{picture}: {b.Speed * 3.6:F1} km/h, {_car.Vehicle.Transmission.GearLabel}, heading {b.Heading * 57.3:F0}, node at {_car.Position}");
        }
        int marks = GetNode<SkidMarks>("Main/SkidMarks").Count;
        var camera = GetNode<ChaseCamera>("Main/Camera");
        camera.SetProcess(false);
        var front = _car.ToGlobal(Axes.ToGodot(1.28, 0.8, 0.3));
        camera.LookAtFromPosition(_car.ToGlobal(Axes.ToGodot(2.6, 2.3, 0.55)), front);
        await Save("6-wheel");
        camera.LookAtFromPosition(_car.Position + new Vector3(0, 28, 0.1f), _car.Position);
        await Save("7-above");
        bool ok = turned > 0.1 && marks > 100 && _car.Vehicle.Body.Speed < 0.1;
        GD.Print($"{(ok ? "PASS" : "FAIL")}: turned {turned * 57.3:F0} deg left, {marks} skid prints, final speed {_car.Vehicle.Body.Speed:E1} m/s");
        GetTree().Quit(ok ? 0 : 1);
    }

    static void Press(Key key, bool down) => Input.ParseInputEvent(new InputEventKey { PhysicalKeycode = key, Keycode = key, Pressed = down });

    async Task Save(string name)
    {
        if (_folder == "") return;
        for (int i = 0; i < 2; i++) await ToSignal(RenderingServer.Singleton, RenderingServer.SignalName.FramePostDraw);
        GetViewport().GetTexture().GetImage().SavePng($"{_folder}/{name}.png");
    }
}
