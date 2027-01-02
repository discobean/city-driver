using System.Runtime.InteropServices;

namespace CityDriver.Sim.Drivetrain;

/// <summary>The C functions of Native/bridge.cpp.</summary>
static unsafe partial class RevforgeNative
{
    const string Library = "revforge_bridge";

    [StructLayout(LayoutKind.Sequential)] public struct Controls { public double Throttle, Brake, Handbrake; }
    [StructLayout(LayoutKind.Sequential)] public struct WheelIn { public double ContactSpeed, Reaction, Friction; }
    [StructLayout(LayoutKind.Sequential)] public struct WheelSoundIn { public float X, Y, Load, SlideLong, SlideLat, Roll, Radius, Saturation; }
    [StructLayout(LayoutKind.Sequential)] public struct Pose { public float AtX, AtY, AtZ, ForwardX, ForwardY, ForwardZ, UpX, UpY, UpZ, Seconds; }
    [StructLayout(LayoutKind.Sequential)]
    public struct State
    {
        public double Rpm, Torque, Load, BoostBar, Clutch, ClutchSlipKw, CoolantC, OilC, FuelLph, GearboxLoad, GearboxWear, IdleRpm, RedlineRpm;
        public int Gear, Gears, Running, Cranking, Broken, Electric;
    }

    public sealed class Handle() : SafeHandle(0, true)
    {
        public override bool IsInvalid => handle == 0;
        protected override bool ReleaseHandle() { cd_destroy(handle); return true; }
    }

    [LibraryImport(Library, StringMarshalling = StringMarshalling.Utf8)]
    public static partial Handle cd_create(string? preset, string? json, int massKg, int sampleRate, byte* error, int errorSize);
    [LibraryImport(Library)] private static partial void cd_destroy(nint car);
    [LibraryImport(Library)] public static partial int cd_preset(int index, byte* id, byte* name, int size);
    [LibraryImport(Library)] public static partial int cd_attach(Handle car, double* inertia, double radius);
    [LibraryImport(Library)] public static partial void cd_differential(Handle car, int where, int kind, double preload, double driveLock, double coastLock, double biasRatio, double viscous, double frontShare);
    [LibraryImport(Library)] public static partial void cd_step(Handle car, Controls* controls, double acceleration, WheelIn* wheels, double* omega);
    [LibraryImport(Library)] public static partial void cd_place(Handle car, double* omega);
    [LibraryImport(Library)] public static partial void cd_crank(Handle car);
    [LibraryImport(Library)] public static partial void cd_shift(Handle car, int direction);
    [LibraryImport(Library)] public static partial void cd_manual(Handle car, int manual);
    [LibraryImport(Library)] public static partial void cd_shift_mode(Handle car, int mode);
    [LibraryImport(Library)] public static partial void cd_selector(Handle car, int selector);
    [LibraryImport(Library)] public static partial void cd_repair(Handle car);
    [LibraryImport(Library)] public static partial void cd_state(Handle car, State* state);
    [LibraryImport(Library)] public static partial void cd_power(Handle car, double* power);
    [LibraryImport(Library)] public static partial void cd_push_sound(Handle car, WheelSoundIn* wheels, double speed);
    [LibraryImport(Library)] public static partial void cd_listen(Handle car, Pose* pose);
    [LibraryImport(Library)] public static partial void cd_render(Handle car, float* left, float* right, int frames, float volume);
    [LibraryImport(Library)] public static partial void cd_squeal(Handle car, float* share, float* hz);
    [LibraryImport(Library)] public static partial uint cd_pops(Handle car, float* force);

    // Godot loads assemblies in its own way, so look for the library next to this one explicitly.
    static RevforgeNative() => NativeLibrary.SetDllImportResolver(typeof(RevforgeNative).Assembly, (name, assembly, _) =>
    {
        if (name != Library) return 0;
        string file = OperatingSystem.IsMacOS() ? $"lib{Library}.dylib" : $"lib{Library}.so";
        foreach (string? folder in new[] { Path.GetDirectoryName(assembly.Location), AppContext.BaseDirectory })
            if (!string.IsNullOrEmpty(folder) && NativeLibrary.TryLoad(Path.Combine(folder, file), out nint library)) return library;
        return NativeLibrary.TryLoad(Library, assembly, null, out nint found) ? found : 0;
    });
}
