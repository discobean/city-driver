using CityDriver.Sim.Drivetrain;
using Godot;

namespace CityDriver;

/// <summary>Switches between cars, between manual and automatic, and between the places to start from.</summary>
public partial class Garage : Node
{
    static readonly string[] Cars = ["mustang_gt", "aventador", "audi_s1", "porsche_930", "skyline_r34", "gwagon", "wrangler", "fiat126", "focus_rs", "rx7", "stuntcar"];

    [Export] public CarNode Car { get; set; } = null!;
    [Export] public CarSound Sound { get; set; } = null!;

    int _car;

    public static int CarCount => Cars.Length;
    public bool Manual { get; private set; }

    public override void _UnhandledInput(InputEvent e)
    {
        if (e is InputEventJoypadButton { Pressed: true } button)
            switch (button.ButtonIndex)
            {
                case JoyButton.DpadRight: ChooseCar((_car + 1) % Cars.Length); break;
                case JoyButton.DpadLeft: ChooseCar((_car + Cars.Length - 1) % Cars.Length); break;
                case JoyButton.DpadUp: NextStart(); break;
                case JoyButton.DpadDown: Car.AidsOn = !Car.AidsOn; break;
                case JoyButton.Back: ChooseGearbox(!Manual); break;
            }
        if (e is not InputEventKey { Pressed: true, Echo: false } key) return;
        switch (key.PhysicalKeycode)
        {
            case Key.C: ChooseCar((_car + 1) % Cars.Length); break;
            case Key.V: ChooseCar((_car + Cars.Length - 1) % Cars.Length); break;
            case Key.F: Car.AidsOn = !Car.AidsOn; break;
            case Key.Key1: Car.StartFrom(null); break;
            case Key.Key2: Car.StartFrom(Car.Ground.Tracks[0]); break;
            case Key.Key3: Car.StartFrom(Car.Ground.Tracks[1]); break;
            case Key.T: ChooseGearbox(!Manual); break;
        }
    }

    // The ground, then each track in turn.
    void NextStart()
    {
        int next = Car.Track is null ? 0 : Car.Ground.Tracks.ToList().IndexOf(Car.Track) + 1;
        Car.StartFrom(next < Car.Ground.Tracks.Count ? Car.Ground.Tracks[next] : null);
    }

    public void ChooseCar(int car)
    {
        (_car, Manual) = (car, false);
        Replaced(Car.Load($"res://cars/{Cars[car]}.json"));
    }

    public void ChooseGearbox(bool manual)
    {
        Manual = manual;
        Replaced(Car.Refit(manual));
    }

    // The audio thread must let go of the old drivetrain before it is disposed.
    void Replaced(IDrivetrain? old)
    {
        Sound.Use(Car.Vehicle.Drivetrain as ISoundSource);
        (old as IDisposable)?.Dispose();
    }
}
