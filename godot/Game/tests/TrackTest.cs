using Godot;

namespace CityDriver;

/// <summary>
/// Starts on the stunt track with the keys a player would use, then takes pictures around it.
/// Run: godot-mono --path godot/Game --audio-driver Dummy res://tests/track_test.tscn -- output-folder
/// </summary>
public partial class TrackTest : Node
{
    // Name, metres along, speed (m/s), and seconds until the picture.
    static readonly (string Name, double Along, double Speed, double Wait)[] Places =
        [("humps", 48, 20, 1.2), ("hill", 185, 20, 1.6), ("corner", 290, 18, 1.2), ("s-bend", 455, 17, 1.5), ("gap", 1008, 21, 1.75), ("landing", 1008, 22, 2.8)];

    public override async void _Ready()
    {
        string folder = OS.GetCmdlineUserArgs().FirstOrDefault() ?? "";
        var car = GetNode<CarNode>("Main/Car");
        var camera = GetNode<ChaseCamera>("Main/Camera");
        var track = car.Ground.Tracks[0];
        bool ok = true;
        async Task Ticks(double seconds) { for (int i = 0; i < seconds * Engine.PhysicsTicksPerSecond; i++) await ToSignal(GetTree(), SceneTree.SignalName.PhysicsFrame); }
        async Task Save(string name)
        {
            for (int i = 0; i < 3; i++) await ToSignal(RenderingServer.Singleton, RenderingServer.SignalName.FramePostDraw);
            if (folder != "") GetViewport().GetTexture().GetImage().SavePng($"{folder}/{name}.png");
        }
        async Task Tap(Key key) { Press(key, true); await Ticks(0.05); Press(key, false); await Ticks(1); }
        double Up() => car.Vehicle.Body.Origin.Z;
        void Expect(bool good, string what) { GD.Print($"{(good ? "ok" : "WRONG")}: {what}, {Up():F2} m up"); ok &= good; }

        await Ticks(1);
        Expect(Up() < 0.2, "starts on the ground");
        await Tap(Key.Key2); await Save("track-start");
        Expect(Math.Abs(Up() - 5) < 0.2, "2 puts it on the track");
        await Tap(Key.Key3); await Save("ramp-start");
        Expect(Math.Abs(Up() - 9) < 0.2 && car.Track == car.Ground.Tracks[1], "3 puts it on the Little Ramp");
        await Tap(Key.Key2);
        await Tap(Key.C);
        Expect(Math.Abs(Up() - 5) < 0.2, "the next car starts there too");
        await Tap(Key.T); await Tap(Key.R);
        Expect(Math.Abs(Up() - 5) < 0.2, "so does a reset");
        await Tap(Key.Key1);
        Expect(Up() < 0.2, "1 puts it back on the ground");

        // Thrown off the track: back to where it left it. Rolled on the ground: stands up there.
        await Tap(Key.Key2);
        var edge = track.At(300);
        car.PlaceAt(edge.X, edge.Y, edge.Heading - 0.9, 14);
        await Ticks(4);
        var fell = car.Vehicle.Body;
        Expect(fell.Origin.Z < 3, "drives off the edge");
        await Tap(Key.R);
        double back = track.Nearest(car.Vehicle.Body.X, car.Vehicle.Body.Y, 1)?.Along ?? -1;
        Expect(back is > 295 and < 325 && Up() > 4, $"R puts it back {back:F0} m along the track");
        await Save("track-recovered");
        await Tap(Key.Key1);
        car.PlaceAt(235, 13.8, 0, 20);
        await Ticks(7);
        var (cx, cy) = (car.Vehicle.Body.X, car.Vehicle.Body.Y);
        Expect(car.Vehicle.Body.AxisUp.Z < 0.5, "rolls over on the ground");
        await Tap(Key.R);
        Expect(car.Vehicle.Body.AxisUp.Z > 0.95 && Math.Abs(car.Vehicle.Body.X - cx) + Math.Abs(car.Vehicle.Body.Y - cy) < 1, "R stands it up where it lay");

        foreach (var (name, along, speed, wait) in Places)
        {
            var at = track.At(along);
            car.PlaceAt(at.X, at.Y, at.Heading, speed);
            await Ticks(wait);
            await Save($"track-{name}");
            var b = car.Vehicle.Body;
            GD.Print($"{name}: {b.Speed * 3.6:F0} km/h, {b.Origin.Z:F1} m up, {car.Vehicle.Wheels.Count(w => w.Contact.Load <= 0)} wheels in the air");
        }
        var ramp = car.Ground.Tracks[1];
        GetNode<Garage>("Main/Garage").ChooseCar(Garage.CarCount - 1);
        foreach (var (name, along, speed, wait) in new[] { ("crest", 120.0, 20.0, 1.6), ("jump", ramp.Gaps[0].From - 25, 22.0, 1.35) })
        {
            var at = ramp.At(along);
            car.PlaceAt(at.X, at.Y, at.Heading, speed);
            await Ticks(wait);
            await Save($"ramp-{name}");
        }
        camera.SetProcess(false);
        // The car from the front, and the whole track from the side the game drew it from.
        camera.LookAtFromPosition(car.GlobalTransform * new Vector3(-2.7f, 1.6f, -4.2f), car.GlobalTransform * new Vector3(0, 0.6f, 0));
        await Save("stuntcar");
        camera.LookAtFromPosition(Axes.ToGodot(-560, -190, 75), Axes.ToGodot(-410, 110, 0));
        await Save("ramp-above");
        foreach (var (name, from, to) in new[] { ("above", new Vector3(-20, 130, -330), new Vector3(-270, 0, -560)), ("side", new Vector3(-95, 14, -500), new Vector3(-150, 5, -560)), ("gap-side", new Vector3(-240, 5, -345), new Vector3(-262, 6, -381)) })
        {
            camera.LookAtFromPosition(from, to);
            await Save($"track-{name}");
        }
        camera.SetProcess(true);
        car.StartFrom(track);
        await Ticks(3);
        GD.Print($"{(ok ? "PASS" : "FAIL")}, {Engine.GetFramesPerSecond():F0} frames per second");
        GetTree().Quit(ok ? 0 : 1);
    }

    static void Press(Key key, bool down) => Input.ParseInputEvent(new InputEventKey { PhysicalKeycode = key, Keycode = key, Pressed = down });
}
