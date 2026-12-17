# Port Crane Simulator

A browser-based ship-to-shore crane operator simulator built with React, TypeScript and Three.js (WebGPU with WebGL 2 fallback). The full design is in [SPECIFICATION.md](SPECIFICATION.md); section 32 is authoritative where it differs from earlier sections.

This repository currently contains **Stage 1: Physics foundation** and **Stage 2: Operator cab and controls** (spec §29, §32): the production crane simulation, spreader and twistlock operation, a detailed operator cab with live instruments, and a sandbox to operate and test it all.

## Running

```bash
npm install
npm run dev        # sandbox at http://localhost:5173
npm test           # automated physics tests
npm run typecheck
npm run build
```

Add `?renderer=webgl` to the URL to force the WebGL 2 backend (default picks WebGPU when available).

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
    cargo/                     ISO container types, ContainerLifecycle (the §32.1 state machine)
    spreader/                  SpreaderSystem: alignment, landing guides, twistlocks, connection and release
    simulation/                CraneSimulation (orchestrates one fixed step)
    data/                      Balancing data: crane generations, anti-sway levels (JSON)
  environments/shared          OperatorCab (3D cab model) and CabDisplays (live instrument screens)
  environments/physics-sandbox Sandbox scene, runtime and panels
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
