using CityDriver.Sim;
using Godot;

namespace CityDriver;

/// <summary>
/// Drives the real game and listens to it: the pitch must be the engine's, and the sound must never break up.
/// It plays silently, but needs a real audio device: the Dummy driver takes bigger bites than the sound buffer holds.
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
        var sound = GetNode<EngineSound>("Main/EngineSound");
        await Listen(1.5);                              // start-up
        int skips = sound.Skips;

        var idle = await Listen(1);
        double rpm = car.Vehicle.Engine.Omega * SimMath.ToRpm, heard = Pitch(idle);
        Press(Key.W, true);
        var launch = await Listen(3);
        double top = car.Vehicle.Engine.Omega * SimMath.ToRpm;
        Press(Key.W, false);
        var lift = await Listen(1.5);
        skips = sound.Skips - skips;

        double quiet = Loudness(idle), loud = Loudness(launch);
        GD.Print($"idle {rpm:F0} rpm, heard {heard:F0} rpm; loudness idle {quiet:F3}, launch {loud:F3} (reached {top:F0} rpm), lift {Loudness(lift):F3}; {skips} skips");
        bool ok = Math.Abs(heard - rpm) < 0.03 * rpm && quiet > 0.01 && loud > quiet && skips == 0;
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

    /// <summary>The sound repeats once per engine cycle, two turns of the crank. Finds that period.</summary>
    static double Pitch(float[] x)
    {
        double rate = AudioServer.GetMixRate(), best = double.MinValue, rpm = 0;
        for (double candidate = 500; candidate <= 1000; candidate += 2)
        {
            int lag = (int)(120 / candidate * rate);
            double sum = 0;
            for (int i = lag; i < x.Length; i++) sum += x[i] * x[i - lag];
            if (sum / (x.Length - lag) > best) { best = sum / (x.Length - lag); rpm = candidate; }
        }
        return rpm;
    }

    static void Press(Key key, bool down) => Input.ParseInputEvent(new InputEventKey { PhysicalKeycode = key, Keycode = key, Pressed = down });
}
