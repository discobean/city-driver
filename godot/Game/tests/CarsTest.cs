using Godot;

namespace CityDriver;

/// <summary>
/// Takes a picture of each car, from the side and the front, to check that body and wheels fit, and from behind
/// with its left wheels up on a kerb, to check that they move as their axles should. The last is in a slide, to
/// check how far the tyres bend.
/// Run: godot-mono --path godot/Game --audio-driver Dummy res://tests/cars_test.tscn -- output-folder
/// </summary>
public partial class CarsTest : Node
{
    public override async void _Ready()
    {
        string folder = OS.GetCmdlineUserArgs().FirstOrDefault() ?? ".";
        var car = GetNode<CarNode>("Main/Car");
        var garage = GetNode<Garage>("Main/Garage");
        var camera = GetNode<ChaseCamera>("Main/Camera");
        camera.SetProcess(false);
        for (int i = 0; i < Garage.CarCount; i++)
        {
            garage.ChooseCar(i);
            Input.ParseInputEvent(new InputEventKey { PhysicalKeycode = Key.S, Keycode = Key.S, Pressed = true });
            for (int t = 0; t < 60; t++) await ToSignal(GetTree(), SceneTree.SignalName.PhysicsFrame);
            foreach (var (view, at) in new[] { ("side", new Vector3(-5.2f, 1.1f, 0)), ("front", new Vector3(-3.2f, 1.5f, -4.2f)) })
            {
                camera.LookAtFromPosition(car.Position + at, car.Position + new Vector3(0, 0.6f, 0));
                for (int f = 0; f < 3; f++) await ToSignal(RenderingServer.Singleton, RenderingServer.SignalName.FramePostDraw);
                GetViewport().GetTexture().GetImage().SavePng($"{folder}/{System.IO.Path.GetFileNameWithoutExtension(car.CarFile)}-{view}.png");
            }
            car.PlaceAt(120, 31.2, 0, 0);
            car.Vehicle.Lift(0.3);
            for (int t = 0; t < 200; t++) await ToSignal(GetTree(), SceneTree.SignalName.PhysicsFrame);
            camera.LookAtFromPosition(car.Position + new Vector3(0.3f, 0.35f, 4.6f), car.Position + new Vector3(0, 0.5f, 0));
            for (int f = 0; f < 3; f++) await ToSignal(RenderingServer.Singleton, RenderingServer.SignalName.FramePostDraw);
            GetViewport().GetTexture().GetImage().SavePng($"{folder}/{System.IO.Path.GetFileNameWithoutExtension(car.CarFile)}-kerb.png");
            void Press(Key key, bool down) => Input.ParseInputEvent(new InputEventKey { PhysicalKeycode = key, Keycode = key, Pressed = down });
            Press(Key.S, false); Press(Key.A, true);
            car.PlaceAt(0, 0, 0, 20);
            for (int t = 0; t < 90; t++) await ToSignal(GetTree(), SceneTree.SignalName.PhysicsFrame);
            camera.LookAtFromPosition(car.GlobalTransform * new Vector3(1.1f, 0.5f, -5.2f), car.GlobalTransform * new Vector3(0.3f, 0.45f, 0));
            await ToSignal(RenderingServer.Singleton, RenderingServer.SignalName.FramePostDraw);
            GetViewport().GetTexture().GetImage().SavePng($"{folder}/{System.IO.Path.GetFileNameWithoutExtension(car.CarFile)}-slide.png");
            Press(Key.A, false);
            GD.Print(car.CarName);
        }
        GetTree().Quit();
    }
}
