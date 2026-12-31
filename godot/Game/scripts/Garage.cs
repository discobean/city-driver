using CityDriver.Sim.Drivetrain;
using Godot;

namespace CityDriver;

/// <summary>Switches between cars, between manual and automatic, and between the places to start from.</summary>
public partial class Garage : Node
{
    static readonly string[] Cars = ["mustang_gt", "aventador", "audi_s1", "porsche_930", "skyline_r34", "gwagon", "wrangler", "fiat126", "stuntcar"];

    [Export] public CarNode Car { get; set; } = null!;
    [Export] public CarSound Sound { get; set; } = null!;

    int _car;

    public static int CarCount => Cars.Length;
    public bool Manual { get; private set; }

    public override void _UnhandledKeyInput(InputEvent e)
    {
        if (e is not InputEventKey { Pressed: true, Echo: false } key) return;
        switch (key.PhysicalKeycode)
        {
            case Key.C: ChooseCar((_car + 1) % Cars.Length); break;
            case Key.V: ChooseCar((_car + Cars.Length - 1) % Cars.Length); break;
            case Key.Key1: Car.StartFrom(null); break;
            case Key.Key2: Car.StartFrom(Car.Ground.Tracks[0]); break;
            case Key.Key3: Car.StartFrom(Car.Ground.Tracks[1]); break;
            case Key.T: ChooseGearbox(!Manual); break;
        }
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
