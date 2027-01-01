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
        Expect(car.Controls == new Controls(), "a stick and trigger that rest off centre do nothing");
        await Push(JoyAxis.TriggerRight, 0.52f);
        Expect(Near(car.Controls.Throttle, 0.35) && hud.ShowsGamepad, "R2 half way is a third of the throttle, and shows the controller's help");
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
        Expect(Near(car.Controls.Throttle, 0.35), "and back to a third when let go");
        foreach (var (trigger, pedal) in new[] { (0.28f, 0.125), (0.52f, 0.354), (0.76f, 0.65), (1f, 1.0) })
        {
            await Push(JoyAxis.TriggerRight, trigger); double throttle = car.Controls.Throttle; await Push(JoyAxis.TriggerRight, 0);
            await Push(JoyAxis.TriggerLeft, trigger); double brake = car.Controls.Brake; await Push(JoyAxis.TriggerLeft, 0);
            Expect(Near(throttle, pedal) && Near(brake, pedal), $"trigger at {trigger:P0} gives {throttle:P0} throttle or {brake:P0} brakes");
        }
        await Hold(Key.S, true);
        Expect(car.Controls.Brake == 1, "S still brakes fully");
        await Hold(Key.S, false);
        await Push(JoyAxis.TriggerRight, 0);
        double Turned(float stick, double kmh)
        {
            car.Vehicle.Push(kmh / 3.6);
            Input.ParseInputEvent(new InputEventJoypadMotion { Device = Made, Axis = JoyAxis.LeftX, AxisValue = -stick });
            Input.FlushBufferedEvents();
            return Driver.Read(car.Vehicle.Body.Speed).Steer;
        }
        foreach (var (kmh, steers) in new[] { (0.0, new[] { 0.0, 0.03, 0.09, 0.26, 0.51, 1 }), (100, [0, 0.02, 0.05, 0.20, 0.45, 1]), (150, [0, 0.01, 0.04, 0.18, 0.42, 1]), (250, [0, 0.01, 0.04, 0.18, 0.42, 1]) })
        {
            var got = new[] { 0.09f, 0.2f, 0.3f, 0.5f, 0.7f, 1f }.Select(stick => Turned(stick, kmh)).ToArray();
            Expect(got.Zip(steers).All(p => Near(p.First, p.Second)), $"at {kmh} km/h, 9, 20, 30, 50, 70 and 100% of the stick steer {string.Join(", ", got.Select(g => $"{g:P0}"))}");
        }
        // What is shown, with the wheels given time to turn.
        car.Reset();
        await Push(JoyAxis.TriggerLeft, 0.52f); await Push(JoyAxis.TriggerRight, 0.28f); await Push(JoyAxis.LeftX, 0.7f);
        await Wait(0.5);
        for (int i = 0; i < 3; i++) await ToSignal(RenderingServer.Singleton, RenderingServer.SignalName.FramePostDraw);
        // The Mustang's wheels turn 0.55 rad, or 31.5 degrees.
        Expect(hud.Pedals == "Throttle 13%   Brakes 35%   Steering 16° right", $"shows \"{hud.Pedals}\"");
        if (folder != "") GetViewport().GetTexture().GetImage().SavePng($"{folder}/input-pedals.png");
        await Push(JoyAxis.TriggerLeft, 0); await Push(JoyAxis.TriggerRight, 0);
        // Looking around: how far the camera is from straight behind the car, in degrees to its left, and how high.
        var camera = GetNode<ChaseCamera>("Main/Camera");
        (double Round, double Up) View()
        {
            var p = car.GlobalTransform.AffineInverse() * camera.GlobalPosition;
            return (Math.Atan2(-p.X, p.Z) * 57.3, p.Y);
        }
        async Task Picture(string name)
        {
            for (int i = 0; i < 3; i++) await ToSignal(RenderingServer.Singleton, RenderingServer.SignalName.FramePostDraw);
            if (folder != "") GetViewport().GetTexture().GetImage().SavePng($"{folder}/{name}.png");
        }
        car.Reset(); await Push(JoyAxis.LeftX, 0); await Wait(1);
        var usual = View();
        Expect(Math.Abs(usual.Round) < 1 && Math.Abs(usual.Up - 2.3) < 0.1, $"the usual view is straight behind, {usual.Up:F1} m up");
        await Push(JoyAxis.RightX, 1); await Wait(0.5); await Push(JoyAxis.RightX, 0);
        await Push(JoyAxis.RightY, 1); await Wait(0.15); await Push(JoyAxis.RightY, 0);
        var looked = View();
        await Picture("camera-look");
        Expect(Math.Abs(looked.Round) > 40 && looked.Up > usual.Up + 1, $"the right stick moves it {looked.Round:F0} degrees round and to {looked.Up:F1} m up");
        await Wait(3);
        Expect(Math.Abs(View().Round - looked.Round) < 2, "it stays there while the car stands");
        car.Vehicle.Push(15); await Push(JoyAxis.TriggerRight, 0.6f); await Wait(0.8);
        double soon = View().Round;
        await Wait(1.5); double later = View().Round;
        await Wait(6); double end = View().Round;
        Expect(Math.Abs(later) < Math.Abs(soon) && Math.Abs(later) > 3 && Math.Abs(end) < 3, $"driving, it drifts back: {soon:F0}, {later:F0}, then {end:F0} degrees");
        await Push(JoyAxis.TriggerRight, 0);
        car.Vehicle.Push(150 / 3.6);
        await Push(JoyAxis.LeftX, -0.5f);
        Expect(car.Controls.Slack is > 0.3 and < 0.6, "the tyres share the steering with a half-pushed stick");
        await Hold(Key.D, true);
        Expect(car.Controls.Slack == 0, "a key holds it rigid");
        Expect(car.Controls.Steer == -1, "D overrules it to the right");
        await Hold(Key.D, false); await Push(JoyAxis.LeftX, 1);
        Expect(car.Controls.Steer == -1, "stick full right steers full right");
        // The selector needs the car to be standing.
        car.Reset();
        await Push(JoyAxis.LeftX, 0); await Push(JoyAxis.TriggerLeft, 1); await Button(JoyButton.A, true);
        Expect(car.Controls is { Brake: 1, Handbrake: 1, Throttle: 0, Steer: 0 }, "L2 brakes, cross pulls the handbrake");
        await Button(JoyButton.A, false); await Wait(3);
        await Tap(JoyButton.LeftShoulder);
        Expect(car.Vehicle.Drivetrain.GearLabel == "N", $"L1 moves the selector down: {car.Vehicle.Drivetrain.GearLabel}");
        await Tap(JoyButton.RightShoulder);
        Expect(car.Vehicle.Drivetrain.GearLabel.StartsWith('D'), $"R1 moves it up: {car.Vehicle.Drivetrain.GearLabel}");
        await Push(JoyAxis.TriggerLeft, 0);
        await Tap(JoyButton.DpadDown); bool off = !car.Vehicle.Aids.On; await Tap(JoyButton.DpadRight); bool kept = !car.Vehicle.Aids.On; await Tap(JoyButton.DpadLeft); await Tap(JoyButton.DpadDown);
        Expect(off && kept && car.Vehicle.Aids.On, "D-pad down switches ABS and traction control, for every car");
        // Kicked sideways at 90 km/h with the handbrake, then hands off.
        car.PlaceAt(0, 0, 0, 25);
        await Push(JoyAxis.LeftX, -1); await Button(JoyButton.A, true); await Wait(0.25);
        await Button(JoyButton.A, false); await Push(JoyAxis.LeftX, 0);
        double sideways = 0;
        for (int i = 0; i < 30; i++) { await Wait(0.1); var body = car.Vehicle.Body; sideways = Math.Max(sideways, Math.Abs(Math.Atan2(body.Left, body.Forward)) * 57.3); }
        Expect(sideways is > 8 and < 70, $"let go of, the car catches its own slide of {sideways:F0} degrees");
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
