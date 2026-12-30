using CityDriver.Sim;
using Godot;

namespace CityDriver;

/// <summary>Speed, gear and what each tyre is doing.</summary>
public partial class Hud : CanvasLayer
{
    static readonly string[] Names = ["Front left", "Front right", "Rear left", "Rear right"];

    [Export] public CarNode Car { get; set; } = null!;
    readonly Label _speed = new(), _tyres = new(), _message = new();

    public override void _Ready()
    {
        Add(_speed, 34, Control.LayoutPreset.BottomLeft);
        Add(_tyres, 15, Control.LayoutPreset.TopLeft);
        Add(_message, 24, Control.LayoutPreset.Center);
        var keys = new Label { Text = "W/S throttle, brake   A/D steer   Space handbrake   E/Q selector up, down (R N D)   I start   R reset" };
        Add(keys, 14, Control.LayoutPreset.BottomRight);
    }

    void Add(Label label, int size, Control.LayoutPreset corner)
    {
        label.AddThemeFontSizeOverride("font_size", size);
        label.AddThemeColorOverride("font_outline_color", new(0, 0, 0, 0.7f));
        label.AddThemeConstantOverride("outline_size", 6);
        label.GrowHorizontal = corner switch { Control.LayoutPreset.BottomRight => Control.GrowDirection.Begin, Control.LayoutPreset.Center => Control.GrowDirection.Both, _ => Control.GrowDirection.End };
        label.GrowVertical = corner is Control.LayoutPreset.TopLeft ? Control.GrowDirection.End : Control.GrowDirection.Begin;
        AddChild(label);
        label.SetAnchorsAndOffsetsPreset(corner, Control.LayoutPresetMode.Minsize, 16);
    }

    public override void _Process(double delta)
    {
        var v = Car.Vehicle;
        _speed.Text = $"{Math.Abs(v.Body.Forward) * 3.6:F0} km/h   {v.Transmission.GearLabel}   {v.Engine.Omega * SimMath.ToRpm:F0} rpm";
        _tyres.Text = string.Join("\n", v.Wheels.Select(w =>
            $"{Names[w.Index]}: {w.Contact.Load / 1000:F1} kN, {(w.Contact.Load <= 0 ? "in the air" : w.Contact.Sliding ? "sliding" : $"{w.Contact.Saturation * 100:F0}% of peak slip")}"));
        _message.Text = v.Chassis.Crashed ? "Crashed. Press R to reset." : v.Engine.Running ? "" : "Engine stalled. Press I to start.";
    }
}
