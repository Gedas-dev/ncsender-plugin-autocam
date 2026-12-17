## What's Changed

### New Features
- **Cut free**: when a job cuts right through, the last millimetre round the part is now cut at the very end, so no tool works on a part that is already loose.
- **Drill past the bottom**: a new setting for how far a drill may go into the spoilboard. It is 0 at first. Holes that a drill cannot finish without it are milled, or drilled as far as is safe.
- **New checks**: loading is blocked when a cut goes into the table, or when the part is not cut out all the way.

### Improvements
- **Start of a program**: it first lifts to the top of the machine, then moves across, then comes down. The same at every tool change.
- **Machine limits**: they are read again when the machine connects after AutoCAM was opened. Until then the checks say not checked instead of passed.
- **Loading**: AutoCAM asks ncSender once more for a running job, the tools, the limits and the keep-out zones right before it loads.
- **Small screens**: Close and the buttons at the bottom stay in view.

### Bug Fixes
- **Cut around**: with a single end mill of 6, 8, 9.5, 10, 12 or 12.7 mm the part was never cut out, and the checks still said ready.
- **Into the table**: spot drills, drills and V-bits could go through the stock into the table without a warning.
- **Two setups with Z zero on the spoilboard**: the part came out too thick by the stock left on top.
- **Holding tabs**: with a narrow stock margin the tabs held on to nothing, but the note said they did.
- **Short flutes**: a clearing tool you chose yourself cut deeper than its flutes.
- **Flat-bottomed holes**: the point of the drill went into the floor. They are now milled, or the drill stops at the floor.
- **Facing off**: the first pass was as much deeper as the stock left on top.
- **Ramp angle 0**: planning hung. Fields now keep to values that work.
- **Drill feed**: the feed shown is now the feed used, also one you type in.
- **Refresh**: after a tool change it showed the new table but kept the old plan.
- **Save and Download**: they worked while loading was blocked.
- **Two setups**: when AutoCAM chose them for one part, they stayed on for the next.
- **Bodies that cross**: where two bodies in a STEP file overlap, the overlap was cut away.

![The AutoCAM window in version 1.3.0](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-autocam/v1.3.0/docs/demo.gif)
