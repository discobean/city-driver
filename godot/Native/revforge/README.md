# Revforge

A real-time simulation of a car's engine, gearbox, differentials and sound, by Wasabules (MIT, see LICENSE).
Copied from https://github.com/Wasabules/revforge at commit a463a7ac01339c89c8a11cf0db107f93d85b4eca:
`core/` and `presets/`, plus `presets_data.inc`, which its build generates from `presets.json`.

Our changes, inactive unless asked for:

- `kMaxGears` is 9 instead of 8, for nine-speed automatics.
- `naturalBmepBar` (engine setting): the mean pressure on the pistons at peak torque. Revforge estimates it from
  the redline; setting it lets a car reach its published torque.
- `DrivingModel::setEngageRollingBack`: how fast a car may roll back and still get a gear from neutral. Revforge
  allows 0.7 m/s, so a car that starts on a hill rolls back while it finds first gear and then never gets it. With this,
  the synchroniser may also turn the gearbox input shaft backwards, which it has to for the gear to go in.
