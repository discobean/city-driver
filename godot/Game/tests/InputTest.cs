using CityDriver.Sim;
using Godot;

namespace CityDriver;

/// <summary>
/// Drives with a pretend controller, the keyboard, and both at once.
/// Run: godot-mono --path godot/Game --audio-driver Dummy res://tests/input_test.tscn -- output-folder
/// </summary>
public partial class InputTest : Node
{
    // Not a number that a real controller would have.
    const int Made = 9;

    public override async void _Ready()
    {
        string folder = OS.GetCmdlineUserArgs().FirstOrDefault() ?? "";
        GD.Print($"controllers connected: {string.Join(", ", Input.GetConnectedJoypads().Select(d => $"{Input.GetJoyName(d)}{(Input.IsJoyKnown(d) ? "" : " (unknown layout)")}"))}");
        Gamepad.Pretend = Made;
        var car = GetNode<CarNode>("Main/Car");
        var hud = GetNode<Hud>("Main/Hud");
        bool ok = true;
        async Task Wait(double seconds) { for (int i = 0; i < seconds * Engine.PhysicsTicksPerSecond; i++) await ToSignal(GetTree(), SceneTree.SignalName.PhysicsFrame); }
        void Expect(bool good, string what) { GD.Print($"{(good ? "ok" : "WRONG")}: {what} ({car.Controls})"); ok &= good; }
        async Task Push(JoyAxis axis, float value) { Input.ParseInputEvent(new InputEventJoypadMotion { Device = Made, Axis = axis, AxisValue = value }); await Wait(0.1); }
        async Task Hold(Key key, bool down) { Input.ParseInputEvent(new InputEventKey { PhysicalKeycode = key, Keycode = key, Pressed = down }); await Wait(0.1); }
        async Task Button(JoyButton button, bool down) { Input.ParseInputEvent(new InputEventJoypadButton { Device = Made, ButtonIndex = button, Pressed = down }); await Wait(0.1); }
        async Task Tap(JoyButton button) { await Button(button, true); await Button(button, false); }
        bool Near(double a, double b) => Math.Abs(a - b) < 0.02;

        await Wait(1);
        Expect(!hud.ShowsGamepad, "shows the keys at first");
        await Push(JoyAxis.LeftX, 0.06f); await Push(JoyAxis.TriggerRight, 0.03f);
        Expect(car.Controls == new Controls() && !hud.ShowsGamepad, "a stick and trigger that rest off centre do nothing");
        await Push(JoyAxis.TriggerRight, 0.52f);
        Expect(Near(car.Controls.Throttle, 0.5) && hud.ShowsGamepad, "R2 half way is half throttle, and shows the controller's help");
        if (folder != "")
        {
            for (int i = 0; i < 3; i++) await ToSignal(RenderingServer.Singleton, RenderingServer.SignalName.FramePostDraw);
            GetViewport().GetTexture().GetImage().SavePng($"{folder}/input-help.png");
        }
        await Wait(2);
        Expect(car.Vehicle.Body.Forward > 3, $"it drives: {car.Vehicle.Body.Forward * 3.6:F0} km/h");
        await Hold(Key.W, true);
        Expect(car.Controls.Throttle == 1 && !hud.ShowsGamepad, "W on top of it is full throttle");
        await Hold(Key.W, false);
        Expect(Near(car.Controls.Throttle, 0.5), "and back to half when let go");
        await Push(JoyAxis.TriggerRight, 0);
        await Push(JoyAxis.LeftX, -0.54f);
        Expect(Near(car.Controls.Steer, 0.5), "stick half left steers half left");
        await Hold(Key.D, true);
        Expect(car.Controls.Steer == -1, "D overrules it to the right");
        await Hold(Key.D, false); await Push(JoyAxis.LeftX, 1);
        Expect(car.Controls.Steer == -1, "stick full right steers full right");
        await Push(JoyAxis.LeftX, 0); await Push(JoyAxis.TriggerLeft, 1); await Button(JoyButton.A, true);
        Expect(car.Controls is { Brake: 1, Handbrake: 1, Throttle: 0, Steer: 0 }, "L2 brakes, cross pulls the handbrake");
        await Button(JoyButton.A, false); await Wait(3);
        await Tap(JoyButton.LeftShoulder);
        Expect(car.Vehicle.Drivetrain.GearLabel == "N", $"L1 moves the selector down: {car.Vehicle.Drivetrain.GearLabel}");
        await Tap(JoyButton.RightShoulder);
        Expect(car.Vehicle.Drivetrain.GearLabel.StartsWith('D'), $"R1 moves it up: {car.Vehicle.Drivetrain.GearLabel}");
        await Push(JoyAxis.TriggerLeft, 0);
        string first = car.CarName;
        await Tap(JoyButton.DpadRight); string second = car.CarName; await Tap(JoyButton.DpadLeft);
        Expect(second != first && car.CarName == first, $"D-pad changes car: {first}, {second}");
        await Tap(JoyButton.DpadUp); var a = car.Track; await Tap(JoyButton.DpadUp); var b = car.Track; await Tap(JoyButton.DpadUp);
        Expect(a == car.Ground.Tracks[0] && b == car.Ground.Tracks[1] && car.Track is null, $"D-pad up goes to {a?.Name}, {b?.Name}, the ground");
        await Tap(JoyButton.Back);
        Expect(GetNode<Garage>("Main/Garage").Manual, "create changes to manual");
        await Tap(JoyButton.Back);
        car.PlaceAt(50, 5, 0.3, 10); await Wait(0.3); await Tap(JoyButton.Y);
        Expect(car.Vehicle.Body.Speed < 0.5 && car.Vehicle.Body.X > 50, "triangle stands it up where it is");
        GD.Print(ok ? "PASS" : "FAIL");
        GetTree().Quit(ok ? 0 : 1);
    }
}
