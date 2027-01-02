using Godot;

namespace CityDriver;

/// <summary>
/// Drives the real game and listens to it: the engine's pitch must match its revs, the sound must
/// never break up, and flames must come with the pops when the throttle is let go. It plays silently, but needs a real audio device: Godot's Dummy driver takes bigger
/// bites than the sound buffer holds.
/// Run: godot-mono --path godot/Game res://tests/sound_test.tscn
/// </summary>
public partial class SoundTest : Node
{
    readonly AudioEffectCapture _capture = new() { BufferLength = 3 };

    public override async void _Ready()
    {
        AudioServer.AddBusEffect(0, _capture);
        AudioServer.SetBusVolumeDb(0, -80);             // applied after the capture
        var car = GetNode<CarNode>("Main/Car");
        var sound = GetNode<CarSound>("Main/CarSound");
        var garage = GetNode<Garage>("Main/Garage");
        await Listen(3);                                // the starter, then settling
        int skips = sound.Skips;

        var idle = await Listen(2);
        double rpm = car.Vehicle.Drivetrain.EngineRpm, heard = Pitch(idle);
        Press(Key.W, true);
        var launch = await Listen(3);
        double top = car.Vehicle.Drivetrain.EngineRpm;
        Press(Key.W, false);
        Press(Key.S, true);
        var braking = await Listen(1.5);
        await Listen(2.5);
        Press(Key.S, false);
        // Quick swaps must leave nothing behind in the audio thread.
        int swaps = 0;
        for (; swaps < 24; swaps++)
        {
            if (swaps % 2 == 0) garage.ChooseCar(swaps / 2 % Garage.CarCount); else garage.ChooseGearbox(true);
            Press(Key.W, true);
            await Listen(0.15);
            Press(Key.W, false);
        }
        // Each car starts, revs and is heard.
        string cars = "";
        bool heardAll = true;
        int flames = 0;
        for (int i = 1; i <= Garage.CarCount; i++)
        {
            garage.ChooseCar(i % Garage.CarCount);
            await Listen(2);
            Press(Key.W, true);
            double level = Loudness(await Listen(1.5));
            Press(Key.W, false);
            await Listen(1.2);
            flames += car.Flames.Count;
            cars += $", {car.CarName} {level:F2}";
            heardAll &= level > 0.02 && car.Vehicle.Drivetrain.Running && car.Vehicle.Body.Forward > 1;
        }
        garage.ChooseGearbox(false);
        await Listen(2.5);
        var after = await Listen(1);
        skips = sound.Skips - skips;

        double quiet = Loudness(idle), loud = Loudness(launch);
        GD.Print($"idle {rpm:F0} rpm, heard {heard:F0} rpm; loudness idle {quiet:F3}, launch {loud:F3} (reached {top:F0} rpm), locked brakes {Loudness(braking):F3}, "
            + $"idle after {swaps} swaps {Loudness(after):F3}; {skips} skips, {flames} flames{cars}");
        bool ok = Math.Abs(heard - rpm) < 0.04 * rpm && quiet > 0.005 && loud > quiet && Loudness(after) > 0.005 && heardAll && flames > 0 && skips == 0;
        GD.Print(ok ? "PASS" : "FAIL");
        GetTree().Quit(ok ? 0 : 1);
    }

    async Task<float[]> Listen(double seconds)
    {
        _capture.ClearBuffer();
        for (int i = 0; i < seconds * Engine.PhysicsTicksPerSecond; i++) await ToSignal(GetTree(), SceneTree.SignalName.PhysicsFrame);
        return [.. _capture.GetBuffer(_capture.GetFramesAvailable()).Select(f => (f.X + f.Y) / 2)];
    }

    static double Loudness(float[] x) => Math.Sqrt(x.Average(v => (double)v * v));

    /// <summary>A V8 fires four times per turn. Finds the revs whose firing note, and the note above it, are strongest.</summary>
    static double Pitch(float[] x)
    {
        double best = 0, rpm = 0;
        for (double candidate = 500; candidate <= 1000; candidate += 4)
        {
            double firing = candidate / 60 * 4, strength = Tone(x, firing) + Tone(x, 2 * firing);
            if (strength > best) { best = strength; rpm = candidate; }
        }
        return rpm;
    }

    static double Tone(float[] x, double hertz)
    {
        double w = 2 * Math.PI * hertz / AudioServer.GetMixRate(), re = 0, im = 0;
        for (int i = 0; i < x.Length; i++)
        {
            double v = x[i] * (1 - Math.Cos(2 * Math.PI * i / x.Length));
            re += v * Math.Cos(w * i); im += v * Math.Sin(w * i);
        }
        return Math.Sqrt(re * re + im * im) / x.Length;
    }

    static void Press(Key key, bool down) => Input.ParseInputEvent(new InputEventKey { PhysicalKeycode = key, Keycode = key, Pressed = down });
}
