// The part of Revforge that City Driver uses, as plain C functions for C#.
// Two threads: the game steps a car, the audio thread renders it. They meet only in the mailboxes.
#include <cstring>
#include <memory>

#include "revforge/car.hpp"
#include "revforge/mailbox.hpp"
#include "revforge/preset_reader.hpp"
#include "revforge/presets.hpp"
#include "revforge/two_stroke.hpp"

using namespace revforge;

#define API extern "C" __attribute__((visibility("default")))

namespace {

struct Frame {
    SoundDrive drive;
    double time = 0;
};

void copy(const char* from, char* to, int size) {
    if (to != nullptr && size > 0) { std::strncpy(to, from, static_cast<std::size_t>(size) - 1); to[size - 1] = '\0'; }
}

}  // namespace

struct Controls {
    double throttle, brake, handbrake;
};

// What our tyre and brake do to one wheel. Speeds and torques are positive for forward travel and for slowing it.
struct WheelIn {
    double contactSpeed, reaction, friction;
};

struct WheelSoundIn {
    float x, y, load, slideLong, slideLat, roll, radius, saturation;
};

struct Pose {
    float at[3], forward[3], up[3], seconds;
};

struct State {
    double rpm, torque, load, boostBar, clutch, clutchSlipKw, coolantC, oilC, fuelLph, gearboxLoad, gearboxWear, idleRpm, redlineRpm;
    int gear, gears, running, cranking, broken, electric;
};

struct RevCar {
    RevCar(const Powertrain& powertrain, int rate) : car(powertrain, 0), sound(rate), rate(rate) {
        sound.setProfile(car.profile());
        box = car.model().box();
    }
    Car car;
    double time = 0;
    double acceleration = 0;

    Mailbox<Frame> frames;
    Mailbox<ListenerPose> poses;

    // Audio thread
    EngineSound sound;
    int rate;
    GearboxSpec box;
    SoundDriveFollower follower;
};

/// A preset by name, or a car in Revforge's own JSON format. Returns null and a message when it cannot.
API RevCar* cd_create(const char* preset, const char* json, int massKg, int sampleRate, char* error, int errorSize) {
    Powertrain powertrain;
    if (json != nullptr) {
        CarFile file;
        const ReadResult read = readCar(json, file);
        if (!read.ok()) { copy(read.message, error, errorSize); return nullptr; }
        powertrain = file.powertrain;
        coherentTwoStroke(powertrain.engine);
    } else {
        const Preset* found = findPreset(preset);
        if (found == nullptr) { copy("unknown preset", error, errorSize); return nullptr; }
        powertrain = found->powertrain();
    }
    powertrain.car.massKg = massKg;
    return new RevCar(powertrain, sampleRate);
}

API void cd_destroy(RevCar* c) { delete c; }

API int cd_preset(int index, char* id, char* name, int size) {
    std::size_t count = 0;
    const Preset* all = presets(count);
    if (index < 0 || static_cast<std::size_t>(index) >= count) return 0;
    copy(all[index].id, id, size);
    copy(all[index].name, name, size);
    return 1;
}

/// Hands the wheels over: ours carry the tyres and brakes. Returns which are driven, one bit each.
API int cd_attach(RevCar* c, const double* inertia, double radius) {
    c->car.setWheelLink(WheelLink::Torque);
    c->car.setDriver(Driver::ExternalWheels);
    c->car.model().setEngageRollingBack(3.0);
    DrivelineSpec spec = c->car.model().driveline();
    for (int i = 0; i < kWheels; ++i) spec.inertia[static_cast<std::size_t>(i)] = inertia[i];
    spec.radiusM = radius;
    c->car.model().setDriveline(spec);
    int driven = 0;
    for (int i = 0; i < kWheels; ++i) if (drivenWheel(spec.drive, i)) driven |= 1 << i;
    return driven;
}

/// where: 0 front, 1 rear, 2 centre. kind: 0 open, 1 locked, 2 clutch, 3 Torsen, 4 viscous. A negative number keeps its default.
/// A centre differential sits before the final drive, so its preload and viscosity are given there and scaled to the wheels here.
API void cd_differential(RevCar* c, int where, int kind, double preload, double driveLock, double coastLock, double biasRatio, double viscous, double frontShare) {
    DrivelineSpec spec = c->car.model().driveline();
    DiffSpec& d = where == 0 ? spec.front : where == 1 ? spec.rear : spec.center;
    const double share = d.firstShare;
    if (kind >= 0) d = diffSpecOf(static_cast<Differential>(kind));
    d.firstShare = where == 2 && frontShare >= 0 ? frontShare : share;
    if (preload >= 0) d.preloadNm = preload;
    if (driveLock >= 0) d.driveLock = driveLock;
    if (coastLock >= 0) d.coastLock = coastLock;
    if (biasRatio >= 0) d.biasRatio = biasRatio;
    if (viscous >= 0) d.viscousNmsPerRad = viscous;
    if (where == 2 && (kind >= 0 || preload >= 0)) d.preloadNm *= c->car.model().box().finalDrive;
    if (where == 2 && (kind >= 0 || viscous >= 0)) d.viscousNmsPerRad *= c->car.model().box().finalDrive * c->car.model().box().finalDrive;
    c->car.model().setDriveline(spec);
}

/// One millisecond. Writes each wheel's new speed (rad/s).
API void cd_step(RevCar* c, const Controls* controls, double acceleration, const WheelIn* wheels, double* omega) {
    WheelControls driver;
    driver.pedal = controls->throttle;
    driver.brake = controls->brake;
    driver.handbrake = controls->handbrake;
    WheelSubstep ground;
    ground.accelerationMs2 = acceleration;
    for (int i = 0; i < kWheels; ++i) {
        const std::size_t k = static_cast<std::size_t>(i);
        ground.contactMs[k] = wheels[i].contactSpeed;
        ground.reactionNm[k] = wheels[i].reaction;
        ground.brakeNm[k] = wheels[i].friction;
    }
    DrivingModel& m = c->car.model();
    m.substepWheels(driver, ground);
    c->time += 0.001;
    for (int i = 0; i < kWheels; ++i) omega[i] = m.drivelineState().omega(i);
}

API void cd_place(RevCar* c, const double* omega) {
    c->car.model().setWheelOmegas({omega[0], omega[1], omega[2], omega[3]});
}

API void cd_crank(RevCar* c) { c->car.crank(); }
API void cd_shift(RevCar* c, int direction) { c->car.shift(direction); }
API void cd_manual(RevCar* c, int manual) { c->car.setManual(manual != 0); }
API void cd_shift_mode(RevCar* c, int mode) { c->car.setShiftMode(static_cast<ShiftMode>(mode)); }
/// 0 drive, 1 neutral, 2 reverse
API void cd_selector(RevCar* c, int selector) { c->car.setSelector(static_cast<Selector>(selector)); }
API void cd_repair(RevCar* c) { c->car.repairGearbox(); }

API void cd_state(const RevCar* c, State* s) {
    const DrivingModel& m = c->car.model();
    const Powertrain& p = c->car.powertrain();
    const double bar = m.supercharged() || p.engine.aspiration != Aspiration::Natural ? static_cast<double>(p.engine.boostBar) : 0.0;
    *s = State{m.rpm(), m.torqueNm(), m.load(), m.boost() * bar, m.clutch(), m.clutchSlipKw(), m.thermal().coolantC(), m.thermal().oilC(),
               m.consumption().fuelLph(), m.overload(), m.wear(), m.idleRpm(), m.redlineRpm(), m.gear(), m.gears(),
               p.electric || (!m.stalled() && !m.stopped() && !m.cranking()) ? 1 : 0, m.cranking() ? 1 : 0, m.broken() ? 1 : 0, p.electric ? 1 : 0};
}

/// Peak torque (Nm), its rpm, peak power (kW), its rpm.
API void cd_power(const RevCar* c, double* out) {
    const PowerSummary s = powerSummary(c->car.powertrain());
    out[0] = s.peakTorqueNm; out[1] = s.peakTorqueRpm; out[2] = s.peakPowerKw; out[3] = s.peakPowerRpm;
}

/// Tells the audio thread what the car is doing now.
API void cd_push_sound(RevCar* c, const WheelSoundIn* wheels, double speed) {
    Frame frame;
    frame.drive = c->car.soundDrive();
    frame.time = c->time;
    frame.drive.roadSpeedMs = static_cast<float>(speed);
    frame.drive.hasChassis = true;
    frame.drive.chassis.speedMs = static_cast<float>(speed);
    for (int i = 0; i < kWheels; ++i) {
        const WheelSoundIn& in = wheels[i];
        ChassisWheel& w = frame.drive.chassis.wheels[static_cast<std::size_t>(i)];
        w.at = {in.x, in.y, 0.0f};
        w.loadN = in.load;
        w.slipLongMs = in.slideLong;
        w.slipLatMs = in.slideLat;
        w.rollMs = in.roll;
        w.radiusM = in.radius;
        w.saturation = in.saturation;
    }
    c->frames.write(frame);
}

API void cd_listen(RevCar* c, const Pose* p) {
    ListenerPose pose;
    pose.at = {p->at[0], p->at[1], p->at[2]};
    pose.forward = {p->forward[0], p->forward[1], p->forward[2]};
    pose.up = {p->up[0], p->up[1], p->up[2]};
    pose.seconds = p->seconds;
    c->poses.write(pose);
}

/// Audio thread. Allocates nothing.
API void cd_render(RevCar* c, float* left, float* right, int frames, float volume) {
    c->sound.setVolume(volume);
    ListenerPose pose;
    if (c->poses.read(pose)) c->sound.setListenerPose(pose);
    Frame frame;
    if (c->frames.read(frame)) c->follower.push(frame.drive, frame.time);
    constexpr int kSlice = 64;
    for (int done = 0; done < frames;) {
        const int n = frames - done < kSlice ? frames - done : kSlice;
        if (!c->follower.empty()) c->sound.apply(c->follower.advance(static_cast<double>(n) / c->rate), &c->box);
        c->sound.renderStereo(left + done, right + done, n);
        done += n;
    }
}

/// How much each tyre is squealing, 0 to 1, and its note in Hz. Audio thread.
API void cd_squeal(const RevCar* c, float* share, float* hz) {
    for (int i = 0; i < kWheels; ++i) { share[i] = c->sound.chassisSquealShare(i); hz[i] = c->sound.chassisSquealHz(i); }
}

/// How many times the exhaust has popped, and how hard it last did. Audio thread.
API unsigned cd_pops(const RevCar* c, float* force) {
    *force = c->sound.lastPopForce();
    return c->sound.pops();
}
