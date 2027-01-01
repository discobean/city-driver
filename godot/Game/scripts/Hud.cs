using CityDriver.Sim.Drivetrain;
using Godot;

namespace CityDriver;

/// <summary>Speed, gear and what each tyre is doing.</summary>
public partial class Hud : CanvasLayer
{
    static readonly string[] Names = ["Front left", "Front right", "Rear left", "Rear right"];

    [Export] public CarNode Car { get; set; } = null!;
    [Export] public Garage Garage { get; set; } = null!;
    readonly Label _speed = new(), _tyres = new(), _message = new(), _engine = new(), _help = new(), _pedals = new();

    const string KeyboardHelp = "W/S throttle, brake   A/D steer   Space handbrake   E/Q selector up, down (R N D)\nI start engine   R back on the wheels where you crashed\nStart on: 1 the ground   2 the stunt track   3 the Little Ramp   C/V next, previous car\nT manual or automatic (then E/Q change gear)   F ABS and traction control on, off";
    const string GamepadHelp = "R2 throttle   L2 brake   Left stick steer   Right stick look around   Cross handbrake\nR1/L1 selector up, down (R N D)   Options start engine   Triangle back on the wheels where you crashed\nD-pad up next place to start   D-pad left/right change car   Create manual or automatic (then R1/L1 change gear)\nD-pad down ABS and traction control on, off";

    /// <summary>The throttle, brakes and steering shown.</summary>
    public string Pedals => _pedals.Text;
    /// <summary>The help shown is for whichever was used last.</summary>
    public bool ShowsGamepad => _help.Text == GamepadHelp;

    public override void _Ready()
    {
        Add(_speed, 34, Control.LayoutPreset.BottomLeft);
        Add(_pedals, 20, Control.LayoutPreset.BottomLeft);
        // Above the speed.
        _pedals.OffsetTop -= 52;
        _pedals.OffsetBottom -= 52;
        Add(_tyres, 15, Control.LayoutPreset.TopLeft);
        Add(_engine, 15, Control.LayoutPreset.TopRight);
        Add(_message, 24, Control.LayoutPreset.Center);
        _help.HorizontalAlignment = HorizontalAlignment.Right;
        _help.Text = KeyboardHelp;
        Add(_help, 14, Control.LayoutPreset.BottomRight);
    }

    void Add(Label label, int size, Control.LayoutPreset corner)
    {
        label.AddThemeFontSizeOverride("font_size", size);
        label.AddThemeColorOverride("font_outline_color", new(0, 0, 0, 0.7f));
        label.AddThemeConstantOverride("outline_size", 6);
        label.GrowHorizontal = corner switch { Control.LayoutPreset.BottomRight or Control.LayoutPreset.TopRight => Control.GrowDirection.Begin, Control.LayoutPreset.Center => Control.GrowDirection.Both, _ => Control.GrowDirection.End };
        label.GrowVertical = corner is Control.LayoutPreset.TopLeft or Control.LayoutPreset.TopRight ? Control.GrowDirection.End : Control.GrowDirection.Begin;
        AddChild(label);
        label.SetAnchorsAndOffsetsPreset(corner, Control.LayoutPresetMode.Minsize, 16);
    }

    public override void _Input(InputEvent e)
    {
        string? help = e switch
        {
            InputEventKey { Pressed: true } => KeyboardHelp,
            InputEventJoypadButton { Pressed: true } or InputEventJoypadMotion { AxisValue: > 0.3f or < -0.3f } => GamepadHelp,
            _ => null,
        };
        if (help is null || help == _help.Text) return;
        _help.Text = help;
        // Longer or shorter text must still end at the corner.
        _help.SetAnchorsAndOffsetsPreset(Control.LayoutPreset.BottomRight, Control.LayoutPresetMode.Minsize, 16);
    }

    public override void _Process(double delta)
    {
        var v = Car.Vehicle;
        _speed.Text = $"{Math.Abs(v.Body.Forward) * 3.6:F0} km/h   {v.Drivetrain.GearLabel}   {v.Drivetrain.EngineRpm:F0} rpm";
        // What the car gets, after the controller's curves, and where its front wheels really point.
        double steer = Math.Round(v.Steering.Angle * 180 / Math.PI);
        _pedals.Text = $"Throttle {Car.Controls.Throttle * v.Aids.Throttle * 100:F0}%   Brakes {Car.Controls.Brake * 100:F0}%   Steering {Math.Abs(steer):F0}°{(steer > 0 ? " left" : steer < 0 ? " right" : "")}{Working(v.Aids)}";
        _tyres.Text = string.Join("\n", v.Wheels.Select(w =>
            $"{Names[w.Index]}: {w.Contact.Load / 1000:F1} kN, {(w.Contact.Load <= 0 ? "in the air" : w.Contact.Sliding ? "sliding" : $"{w.Contact.Saturation * 100:F0}% of peak slip")}"));
        _engine.Text = $"{Car.CarName}, {(Garage.Manual ? "manual" : "automatic")}\n{Fitted(v.Aids)}\n{Engine(v.Drivetrain)}";
        bool cranking = v.Drivetrain is RevforgeDrivetrain { Gauges.Cranking: true };
        _message.Text = v.Overturned ? $"Overturned. Press {(ShowsGamepad ? "triangle" : "R")} to stand it up." : v.Drivetrain.Running || cranking ? "" : $"Engine stalled. Press {(ShowsGamepad ? "options" : "I")} to start.";
    }

    static string Fitted(Sim.Aids aids)
    {
        string names = string.Join(" and ", new[] { aids.Spec.Abs ? "ABS" : "", aids.Spec.TractionControl ? "traction control" : "" }.Where(n => n != ""));
        return names == "" ? "No ABS or traction control" : $"{names}: {(aids.On ? "on" : "off")}";
    }

    static string Working(Sim.Aids aids) => (aids.AbsWorking ? "   ABS" : "") + (aids.TractionWorking ? "   TRACTION" : "");

    static string Engine(IDrivetrain drivetrain)
    {
        if (drivetrain is not RevforgeDrivetrain r) return "";
        var g = r.Gauges;
        string text = $"{r.PeakTorque:F0} Nm, {r.PeakPowerKw:F0} kW\nTorque now: {g.Torque:F0} Nm";
        if (g.Electric) return text;
        if (g.BoostBar > 0.01) text += $"\nBoost: {g.BoostBar:F2} bar";
        return text + $"\nClutch slip: {g.ClutchSlipKw:F0} kW\nCoolant {g.CoolantC:F0} °C, oil {g.OilC:F0} °C\nFuel: {g.FuelLitresPerHour:F0} L/h"
            + $"\nGearbox: {(g.GearboxBroken ? "broken" : $"{g.GearboxLoad * 100:F0}% of its limit, {g.GearboxWear * 100:F0}% worn")}";
    }
}
