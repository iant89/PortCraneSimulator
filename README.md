# Port Crane Simulator

A browser-based ship-to-shore crane operator simulator built with React, TypeScript and Three.js (WebGPU with WebGL 2 fallback). The full design is in [SPECIFICATION.md](SPECIFICATION.md); section 32 is authoritative where it differs from earlier sections.

This repository currently contains **Stage 1: Physics foundation**, **Stage 2: Operator cab and controls** and **Stage 3: Ship and cargo** (spec §29, §32): the production crane simulation, spreader and twistlock operation, a detailed operator cab with live instruments, a container ship at the berth with a real bay plan, cargo manifest and dependency rules, and a sandbox to operate and test it all.

## Running

```bash
npm install
npm run dev        # sandbox at http://localhost:5173
npm test           # automated physics tests
npm run typecheck
npm run build
```

Add `?renderer=webgl` to the URL to force the WebGL 2 backend (default picks WebGPU when available). `?start=berth` (optionally with `&call=short|feeder|regional`) or `?start=sandbox` skips the main menu; `?debug` exposes the runtime as `window.__pcs`. `&time=dawn|morning|afternoon|dusk|night|<hour>` and `&weather=dynamic|clear|overcast|rain|fog|storm` set the shift's start time and weather.

## Career and progression (Stage 8)

- **Start Shift** works a port call for your career (a new career begins on the Gen 1 legacy mechanical crane); **Continue Career** goes back to an unfinished ship where you left it, or brings the next ship alongside at the hour you left. A half-finished call is saved as a checkpoint of finished moves (`ShipOperations.progress()`): the ship is regenerated from its seed and every box already discharged or loaded is put back, with the shift's pay slip, safety record and damage. Work in progress at the time (a box on the hook, lashings half off, an open hatch) starts again from its resting state, and nothing is paid twice. **Crane Upgrades** is the workshop, **Career Statistics** shows the lifetime record and exports, imports or resets the save.
- `ShipOperations` emits work records (`ops.onRecord`): each finished move with how far off target it first touched down, its landing speed and any contacts; damage, collisions, overload trips, safety violations and the completed call. `ShiftLedger` (src/gameplay/career) prices them: pay by size, weight and hold work, accuracy and gentle-handling bonuses, a completion bonus (more for a clean call), a productivity bonus that never deducts (there is no time pressure), and charges for damage, drops, collisions, overloads and fines. `CareerSession` banks every entry into the career and saves straight away.
- `CraneCatalogue` turns a crane model plus its fitted upgrades into the `CraneConfig` the physics runs. Upgrades change real parameters (drive force, response, speed and braking, service-brake force, hoist speeds, rope stiffness and damping, safe working load, twistlock time, spreader sizes and flippers, anti-sway level, cab instruments, floodlight intensity) and each moves toward the model's structural limit, never past it, so an upgraded old crane is never a newer one. Where the hoist and the ropes both rate the safe working load, the weaker decides. Anti-sway is capped by what each model's drives can carry.
- Each model looks and feels different: riveted lattice boom and classic small-pane cab with analogue dials and lamps (Gen 1), digital readouts, the CMS terminal with a live sway trace, panoramic cabs and a trolley CCTV camera (camera mode **CCTV**) on the newer cranes, and paint schemes per model.
- `SaveSystem` stores a versioned JSON save in localStorage (`pcs.career.v1`), checks and clamps every field on load, keeps an unreadable save aside instead of overwriting it, migrates the pre-release format and supports export/import as text.
- Balancing lives in src/gameplay/data/career.json (models, prices, limits, upgrade tiers) and economy.json (pay and penalties). Test M (src/tests/career.test.ts) covers pricing, upgrades within limits, the physical differences between cranes, anti-sway progression, purchases, statistics, saves and a full career shift.
- URL quick starts (`?start=berth&call=…`) are practice shifts with no pay; add `&career` to work them for the saved career, or `&crane=gen1` to pick a practice crane. `?start=workshop` and `?start=stats` open the career screens.

## Environment (Stage 7)

- `EnvironmentSystem` (src/gameplay/environment) steps inside the fixed physics step from a seeded generator: a shift clock (12 game seconds per second by default, no countdown), solar position for the port's latitude (sea to the east), natural light in lux, dynamic weather (clear, overcast, rain, fog, storm) that blends over game minutes and sets the wind field, wetness, harbour chop and lightning.
- `LightingModel` holds every floodlight (dock and yard masts, boom lights riding the crane, trolley work lights, ship deck lights) and computes illuminance on the ground with the inverse-square cosine law. A photocell switches terminal, crane and ship lights at dusk and in thick fog; truck headlights follow the light and weather.
- The renderer (`EnvironmentView`) only reads that state: vertex-coloured sky with sunset glow, stars, clouds, sun and moon, fog from visibility, eye adaptation for night, floodlight heads, light pools and beams, real spotlights within a fixed per-preset budget (no shader recompiles), rain streaks, wet quay, animated water, raindrops on the windscreen cleared by the wipers, lit ship cabins and navigation lights.
- Audio: wind and gust whistle, rain (drumming in the cab), port hum, distant clanks and ship horns, thunder delayed by distance.
- Tuning lives in src/gameplay/data/environment.json. Test L (src/tests/environment.test.ts) works cargo through sunset and checks floodlights, shadows and visibility.

## Ship berth (Stage 3)

Main menu → **Start Shift** picks a port call and one of your cranes, then puts you in the cab over a container ship at Port Arden, berth 2.

- **The ship.** A generated vessel (coastal feeder or regional carrier, `src/gameplay/data/vessels.json`) with 40 ft bays, rows and tiers numbered like a real bay plan (bays 01/02/03 from the bow, rows 00/odd starboard/even port, tiers 02… in the hold and 82… on deck), holds under hatch covers, lashing bridges, forecastle and aft accommodation. Every hull surface the spreader can hit is a contact box.
- **Cargo.** Nine ISO container types (20/40 ft standard, 40 ft high cube, reefers, open tops, tanks, flat racks) with ISO 6346 IDs and check digits, fictional lines, weights, destinations, cargo class and condition. Arrival stowage is generated for the ship's rotation so each port's cargo comes off without restows.
- **Manifest** (Manifest button or M). Every container with location, type, weight, destination and clearance status; filter by ID, bay, row, tier, size, type, status and movement. It reads the same lifecycle objects the simulation uses, so it is always in sync.
- **Crane management system.** Picks the next container (nearest bay, deck before hold, top down), sends the lashing crew, calls the hatch crew when hold cargo is next, and shows the job on the card, the cab display and a beacon over the box. You can only lock onto a container the crew has cleared; anything with cargo on top, or still lashed, is refused.
- **Placement validation.** A landed container can only be released where it is allowed: discharged boxes in the quay transfer lanes, exports in their assigned slot, seated on the cones. Assigned position, dimensions, 20-on-40, supporting containers, stack height, stack weight, hatch state and reefer sockets are all checked; the reason shows on the job card and radio and UNLOCK is refused until it is fixed.
- **Physics.** The crane simulation now works a cargo world of any number of containers: the load lands on whatever is below it (quay, hatch covers, other containers) and is stopped by anything beside it, with impacts logged as damage. Stacking cones seat a near-miss container onto its slot.
- Until Stage 4 (ground crew) and Stage 5 (trucks), short timed stand-ins do the lashing, securing and hatch-cover work, and discharged boxes wait in the transfer lanes.

## Sandbox controls

| Action | Keyboard | Touch / mouse | Gamepad |
| --- | --- | --- | --- |
| Trolley toward ship / dock | W / S (or ↑ / ↓) | Right joystick up / down | Right stick |
| Gantry left / right | A / D (or ← / →) | Right joystick left / right | Right stick |
| Hoist raise / lower | R / F (or PgUp / PgDn) | Left joystick | Left stick |
| Spreader lock / unlock | L / U | LOCK / UNLOCK buttons | A / B |
| Emergency stop (latching) | X | E-STOP button | Start |
| Horn (hold) | H | HORN switch | |
| Work lights / wipers | G / Y | LIGHTS / WIPERS switches | |
| Radio log | | RADIO switch | |
| Cycle camera (cab, orbit, side) | C | Top bar | |
| Pause | P | Top bar | |
| Look around in the cab | Drag on the view | Drag on the view (VIEW re-centres) | |

Keyboard keys can be rebound under Sandbox controls → Controls → Key bindings (saved in the browser). Joystick sensitivity is adjustable there too.

### Spreader operation (Stage 2)

The sandbox starts with a cleared 40 ft container on landing pad 3 and the empty spreader above the trolley. Drive over it, lower until the LANDED lamp lights, line up the corner castings (the alignment target turns green), press LOCK, wait for the twistlocks to turn, then hoist. Set the container down anywhere and press UNLOCK to release it.

- Twistlocks only lock when the spreader is landed on the roof, the corner castings are within the crane's alignment tolerance, the spreader can telescope to that container size and the container is cleared (not lashed). Otherwise the lock is refused and the reason shows on the cab display, the HUD and the radio log.
- Twistlocks never release under load: the container must be landed first. While the locks turn the hoist cannot raise.
- Spreaders with flippers (generation 3 and up) seat themselves onto a near miss; older spreaders must be placed within the cone tolerance.
- “On pad, lashed” puts down a SECURED container to try the refusal; “Clear lashings” stands in for the ground crew until Stage 4.

The side panels expose crane generation, anti-sway level, container type, mass and off-centre cargo, cable length, wind, frame-rate simulation (fixed 120/90/60/30/20 FPS, variable, and injected stalls) and live crane balancing parameters. Telemetry shows every physics quantity, the fixed-step loop and a swing-angle trace.

## Layout

```
src/
  engine/                      Framework-free foundations
    math/                      Vectors, quaternions, seeded RNG
    simulation/                FixedStepLoop (120 Hz accumulator), SimulationRunner (interpolation)
    physics/                   SuspendedLoad (cable + container), aerodynamics
    rendering/                 WebGPU / WebGL 2 renderer creation
    audio/                     Synthesised Web Audio sounds (twistlocks, horn, drives, warnings)
  gameplay/                    Production game systems
    crane/                     CraneConfig, LinearDrive (trolley, gantry), HoistDrive, presets
    antisway/                  AntiSwaySystem (levels 0-4)
    environment/               WindSystem (deterministic gusts)
    input/                     CraneInput, command filter, keyboard / joystick / gamepad sources, key bindings
    cargo/                     Container types and IDs, ContainerLifecycle (the §32.1 state machine), Vessel bay plan
                               geometry, Stowage, CargoDependencySystem, CargoManifestSystem, CargoGenerator,
                               ShipOperations (crane management system and placement rules)
    spreader/                  SpreaderSystem: alignment, landing guides, twistlocks, connection and release
    simulation/                CraneSimulation (orchestrates one fixed step), CargoWorld (contact boxes, containers)
    data/                      Balancing data: crane generations, anti-sway levels, vessel classes (JSON)
  environments/shared          CraneScene and CraneRuntime (shared by every environment), OperatorCab, CabDisplays
  environments/physics-sandbox Sandbox scene, runtime and panels
  environments/ship-berth      Berth scene (quay, ship, instanced containers), runtime, setup and UI
  ui/                          Shared UI components and styles
  tests/                       Vitest physics tests
```

## Physics model (Stage 1)

- **Fixed timestep.** Physics advances only in steps of exactly 1/120 s through an accumulator. Frame deltas are clamped to 0.1 s, at most 12 steps run per frame, any backlog beyond that is discarded, and the loop pauses while the tab is hidden. Rendering interpolates between the last two physics states (positions lerped, rotations slerped) and never writes back.
- **Trolley and gantry.** Speed-regulated drives with configured acceleration, braking and emergency limits, a motor torque lag, a finite motor force (so a heavy swinging load tugs on the trolley), end-of-travel slowdown and a holding brake.
- **Hoist.** Load-dependent raise speed, acceleration limits, mechanical brake, overload trip from a filtered load cell, and slack-rope protection.
- **Cable and container.** The rope is an elastic, tension-only spring-damper (k = EA / L), so it stretches under load, goes slack when the container is landed and snaps taut when lifted. The container is integrated with Newton's second law under gravity, cable tension, quadratic aerodynamic drag with orientation-dependent exposed area, and ground contact with friction. It also twists about the cable, resisted by rope spread and excited by off-centre wind loads. Swing is never scripted or damped visually.
- **Wind.** Mean speed and direction with Ornstein-Uhlenbeck gusts from a seeded generator stepped at the physics rate, plus a wind-shear profile with height.
- **Anti-sway.** A feedback controller that only changes the trolley (and, at levels 3-4, gantry) speed reference. Levels differ in sensor lag, dead band, damping target, authority, wind-equilibrium estimation, input shaping (ZV / ZVD) and position hold. Everything passes through the same drive limits, so electronics cannot exceed what the crane's motors and brakes can deliver (§32.4).
- **Configuration.** All balancing values live in `src/gameplay/data/*.json` in SI units and can be changed live in the sandbox (§32.2). Generations 1-3 use the §19.3 values.

## Automated tests

`npm test` runs the spec §28 Stage 1 tests against the production modules:

- **A** identical physics at 30/60/90/120 FPS and at a variable frame rate
- **B** load keeps swinging after the trolley stops
- **C** every anti-sway level reduces residual sway, by moving the trolley, within drive limits
- **D** mass, size and wind exposure change behaviour
- **E** pendulum period matches 2π√(L/g) at several cable lengths
- **F** frame stalls are clamped with bounded catch-up; pause does not accrue time
- **G** crane generations differ in speed, acceleration, braking and hoisting, and live upgrades apply

- **H** the spreader refuses to lock onto a container that is still lashed (Stage 2)

Plus spreader tests (landing, alignment, flipper seating, lock refusal in the air, hoist inhibit while locking, no release under load, placement separate from release, no teleport on connection, hard-landing damage), the container lifecycle state machine, input bindings, and loop, math, configuration and safety checks. Tests I to L belong to later stages and are listed as `todo`.

## Deployment

Pushes to `main` deploy to GitHub Pages via `.github/workflows/pages.yml`:
https://iant89.github.io/PortCraneSimulator/
