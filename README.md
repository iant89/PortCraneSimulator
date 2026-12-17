# Port Crane Simulator

A browser-based ship-to-shore crane operator simulator built with React, TypeScript and Three.js (WebGPU with WebGL 2 fallback). The full design is in [SPECIFICATION.md](SPECIFICATION.md); section 32 is authoritative where it differs from earlier sections.

This repository currently contains **Stage 1: Physics foundation** (spec §29, §32.3): the production crane simulation and a physics sandbox to operate and test it.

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
| Emergency stop (latching) | X | E-STOP button | |
| Cycle camera (cab, orbit, side) | C | Top bar | |
| Pause | P | Top bar | |
| Look around in the cab | Drag on the view | Drag on the view | |

The side panels expose crane generation, anti-sway level, container type, mass and off-centre cargo, cable length, wind, frame-rate simulation (fixed 120/90/60/30/20 FPS, variable, and injected stalls) and live crane balancing parameters. Telemetry shows every physics quantity, the fixed-step loop and a swing-angle trace.

## Layout

```
src/
  engine/                      Framework-free foundations
    math/                      Vectors, quaternions, seeded RNG
    simulation/                FixedStepLoop (120 Hz accumulator), SimulationRunner (interpolation)
    physics/                   SuspendedLoad (cable + container), aerodynamics
    rendering/                 WebGPU / WebGL 2 renderer creation
  gameplay/                    Production game systems
    crane/                     CraneConfig, LinearDrive (trolley, gantry), HoistDrive, presets
    antisway/                  AntiSwaySystem (levels 0-4)
    environment/               WindSystem (deterministic gusts)
    input/                     CraneInput, command filter, keyboard / joystick / gamepad sources
    cargo/                     ISO container types
    simulation/                CraneSimulation (orchestrates one fixed step)
    data/                      Balancing data: crane generations, anti-sway levels (JSON)
  environments/physics-sandbox Stage 1 sandbox scene, runtime and panels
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

Plus loop, math, configuration and safety checks (landing, slack rope, overload, emergency stop). Tests H to L belong to later stages and are listed as `todo`.

## Deployment

Pushes to `main` deploy to GitHub Pages via `.github/workflows/pages.yml`:
https://iant89.github.io/PortCraneSimulator/
