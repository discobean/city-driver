using CityDriver.Sim;
using Godot;

namespace CityDriver;

/// <summary>
/// Puts the car on the hills, the ring and each ramp, rolls it over, hits things, and takes pictures.
/// Run: godot-mono --path godot/Game --audio-driver Dummy res://tests/hills_test.tscn -- output-folder
/// </summary>
public partial class HillsTest : Node
{
    // Name, where to start, heading, speed (m/s), and seconds until the picture.
    static readonly (string Name, double X, double Y, double Heading, double Speed, double Wait)[] Places =
    [
        ("straight", 0, 0, 0, 0, 0.5), ("ramp-foot", 178, -14, 0, 3, 1), ("jump", 182, -14, 0, 21, 0.75), ("table", 318, -14, 0, 24, 1.25),
        ("humps", 120, 14, 0, 6, 2.2), ("ring", 182, 215, Math.PI / 2, 17, 0.6), ("hills", 200, -260, 2.2, 14, 2.5), ("hill-skid", 60, -300, 0.5, 18, 1.6),
        ("flip", 235, 13.8, 0, 20, 1.45), ("roof", 235, 13.8, 0, 20, 7), ("kerb", 130, -25, -1.57, 5, 1.05), ("wall", 535, 30, 0, 14, 1.9),
    ];

    public override async void _Ready()
    {
        string folder = OS.GetCmdlineUserArgs().FirstOrDefault() ?? ".";
        var car = GetNode<CarNode>("Main/Car");
        var camera = GetNode<ChaseCamera>("Main/Camera");
        bool ok = true;
        foreach (var (name, x, y, heading, speed, wait) in Places)
        {
            car.PlaceAt(x, y, heading, speed);
            Press(Key.Space, name == "hill-skid");
            for (int i = 0; i < wait * Engine.PhysicsTicksPerSecond; i++) await ToSignal(GetTree(), SceneTree.SignalName.PhysicsFrame);
            for (int f = 0; f < 3; f++) await ToSignal(RenderingServer.Singleton, RenderingServer.SignalName.FramePostDraw);
            GetViewport().GetTexture().GetImage().SavePng($"{folder}/{name}.png");
            // The same moment from the side, close to the ground.
            camera.SetProcess(false);
            var side = car.GlobalTransform * new Vector3(-5.5f, 0.9f, 0);
            side.Y = Mathf.Max(side.Y, (float)car.Ground.Height(-side.Z, -side.X) + 0.6f);
            camera.LookAtFromPosition(side, car.GlobalPosition + Vector3.Up * 0.5f);
            for (int f = 0; f < 2; f++) await ToSignal(RenderingServer.Singleton, RenderingServer.SignalName.FramePostDraw);
            GetViewport().GetTexture().GetImage().SavePng($"{folder}/{name}-side.png");
            camera.SetProcess(true);
            var v = car.Vehicle;
            double above = v.Body.Origin.Z - car.Ground.Height(v.Body.X, v.Body.Y);
            GD.Print($"{name}: {v.Body.Speed * 3.6:F0} km/h, {car.Ground.Height(v.Body.X, v.Body.Y):F1} m up, {above:F2} m above the road, {v.Wheels.Count(w => w.Contact.Load <= 0)} wheels in the air, leaning {Math.Acos(Math.Clamp(v.Body.AxisUp.Z, -1, 1)) * 57.3:F0} deg");
            ok &= above > -1.5 && double.IsFinite(above);
        }
        GD.Print($"{(ok ? "PASS" : "FAIL")}, {Engine.GetFramesPerSecond():F0} frames per second");
        GetTree().Quit(ok ? 0 : 1);
    }

    static void Press(Key key, bool down) => Input.ParseInputEvent(new InputEventKey { PhysicalKeycode = key, Keycode = key, Pressed = down });
}
