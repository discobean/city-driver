# Revforge

A real-time simulation of a car's engine, gearbox, differentials and sound, by Wasabules (MIT, see LICENSE).
Copied from https://github.com/Wasabules/revforge at commit a463a7ac01339c89c8a11cf0db107f93d85b4eca:
`core/` and `presets/`, plus `presets_data.inc`, which its build generates from `presets.json`.

Our change, inactive unless a car asks for it:

- `naturalBmepBar` (engine setting): the mean pressure on the pistons at peak torque. Revforge estimates it from
  the redline; setting it lets a car reach its published torque.
