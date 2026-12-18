================================================================
              PORT CRANE OPERATOR SIMULATOR
                 COMPLETE GAME DEVELOPMENT
                    AND SOFTWARE SPECIFICATION
================================================================
PROJECT TYPE:
3D Browser-Based Industrial Simulation Game
TECHNOLOGY:
React + TypeScript + Three.js + WebGPU
RENDERING:
WebGPU with WebGL fallback
AUDIO:
Web Audio API
TARGET PLATFORMS:
Desktop browsers and mobile browsers
TARGET PERFORMANCE:
60 FPS desktop and capable mobile devices
PHYSICS:
Independent fixed-timestep simulation at 120 Hz
================================================================
1. PROJECT OVERVIEW
================================================================
Build a polished, fully playable, realistic 3D shipping port
crane operator simulator.
The player works as a ship-to-shore gantry crane operator at
a commercial shipping port.
Their responsibility is to unload shipping containers from
massive container vessels, transfer them onto waiting trucks,
and eventually reload the ships with incoming cargo.
The player operates a massive industrial gantry crane from
an elevated operator cab.
This is not an arcade game.
The experience should simulate the responsibilities,
equipment, procedures, and physical challenges associated
with operating an actual container terminal.
The game should emphasize:
- Realistic crane operation.
- Physically simulated suspended containers.
- Two independent crane joysticks.
- Realistic operator cab.
- Container spreader operation.
- Ground crew coordination.
- Physical lashing equipment.
- Container clearance procedures.
- Realistic container stacking.
- Cargo manifests.
- Dependency-based unloading sequences.
- Truck arrival and departure.
- Ship loading and unloading.
- Day and night shifts.
- Dynamic sunlight.
- Industrial floodlighting.
- Wind and weather.
- Crane progression.
- Equipment upgrades that change actual physics.
- Financial rewards and damage penalties.
The ultimate goal is to become an experienced crane
operator, progressing from an old mechanical crane to
modern, sophisticated industrial equipment.
There must be no countdown timer or forced time limit.
The player works at their own pace.
The game should feel like an actual working shipping port.
================================================================
2. TECHNOLOGY STACK AND ARCHITECTURE
================================================================
Use:
- React
- TypeScript
- Three.js
- WebGPU
- WebGL fallback
- Web Audio API
- CSS
Architecture requirements:
- Modular component architecture.
- Separate simulation and rendering systems.
- Dedicated physics subsystem.
- Dedicated crane control subsystem.
- Dedicated cargo management subsystem.
- Dedicated ground crew subsystem.
- Dedicated truck simulation.
- Dedicated environment simulation.
- Dedicated career and progression system.
- Persistent local save system.
- Efficient object pooling.
- Instanced rendering.
- Optimized shadow rendering.
- Performance-aware lighting.
- Responsive desktop and mobile interfaces.
IMPORTANT ARCHITECTURAL RULE:
The simulation must be the source of truth.
Three.js objects are visual representations of simulation
objects.
Never use rendered object transforms as the authoritative
physics state.
Gameplay logic must not depend on rendering frame rate.
All physical simulation must operate independently of
the rendering loop.
================================================================
3. CAMERA AND PLAYER PERSPECTIVE
================================================================
The player operates the crane from inside an elevated
operator cab.
The camera must simulate the operator's normal working
perspective.
Camera characteristics:
- Elevated first-person operator perspective.
- Downward-facing viewing angle.
- Wide field of view.
- Realistic depth perception.
- Smooth camera movement.
- Visible crane structure.
- Visibility of ship deck and dock.
- Ability to inspect different working areas.
The camera must remain attached to the operator cab.
Allow optional camera inspection controls.
The player must be able to observe:
- Container ship deck.
- Ground crew.
- Suspended container.
- Spreader.
- Dock.
- Waiting trucks.
- Cargo staging areas.
Camera movement must not interfere with crane operation.
================================================================
4. REALISTIC OPERATOR CAB
================================================================
Create a detailed 3D crane operator cab.
The cab should resemble a real ship-to-shore crane
operator workstation.
4.1 CAB INTERIOR
Include:
- Large front windows.
- Side windows.
- Window frames.
- Operator chair.
- Control consoles.
- Two joysticks.
- Physical buttons.
- Switches.
- Instrument panels.
- Digital displays.
- Radio equipment.
- Interior lighting.
- Windshield wipers.
- Window reflections.
- Realistic glass materials.
The cab should be positioned high above the container ship.
4.2 CAB VISIBILITY
Visibility should change according to:
- Sun position.
- Time of day.
- Nighttime floodlights.
- Rain.
- Fog.
- Atmospheric conditions.
- Window reflections.
Windshield wipers should function during rain.
4.3 OPERATOR INSTRUMENTATION
Include functional displays showing:
- Hoist height.
- Trolley position.
- Container identification.
- Container weight.
- Spreader status.
- Twistlock status.
- Wind speed.
- Wind direction.
- Anti-sway status.
- Crane operating mode.
- Cargo assignment.
- Ground crew clearance.
- Current earnings.
- Shift time.
Instrument displays must use actual simulation data.
================================================================
5. CRANE OPERATION AND CONTROLS
================================================================
The crane must have physically simulated movement.
The player controls two independent joysticks.
5.1 JOYSTICK ONE: HOIST / CABLE CONTROL
Controls vertical movement.
- Push upward: Raise cable.
- Pull downward: Lower cable.
- Neutral: Stop commanded movement.
The hoist must feature:
- Variable cable length.
- Acceleration.
- Deceleration.
- Cable tension.
- Realistic lifting speed.
- Realistic lowering speed.
- Mechanical braking.
- Load-dependent behavior.
5.2 JOYSTICK TWO: TROLLEY / CRANE MOVEMENT
Controls horizontal spreader movement.
- Forward: Move toward the ship.
- Backward: Move toward the dock.
- Left/right: Lateral positioning where supported.
- Neutral: Stop commanded movement.
The trolley must feature:
- Acceleration.
- Deceleration.
- Maximum operating speed.
- Braking distance.
- Motor response.
- Physical movement.
5.3 DESKTOP CONTROLS
Support:
- WASD or configurable movement keys.
- Separate raise/lower keys.
- Mouse interaction.
- Virtual joystick option.
- Optional gamepad.
5.4 MOBILE CONTROLS
Implement two large virtual joysticks.
Requirements:
- Touch-friendly sizing.
- Independent joystick input.
- Adjustable sensitivity.
- Responsive positioning.
- No accidental browser scrolling.
- Immediate input response.
Both input methods must feed the same underlying
crane control system.
5.5 ADDITIONAL CONTROLS
Include:
- Emergency stop.
- Spreader lock.
- Spreader unlock.
- Camera inspection.
- Horn.
- Work lights.
- Pause.
- Radio communication.
================================================================
6. SPREADER AND CONTAINER HANDLING
================================================================
Implement a realistic container spreader.
The spreader must:
- Align with container dimensions.
- Lower onto the container.
- Engage corner castings.
- Operate twistlocks.
- Confirm locking.
- Lift the container.
- Release the container after placement.
The player must accurately position the spreader.
Do not allow containers to be lifted without successful
twistlock engagement.
Display indicators for:
- Alignment.
- Locking status.
- Successful connection.
- Incorrect positioning.
- Container release.
Include mechanical animations and sound effects.
Container movement must be physically simulated.
================================================================
7. CONTAINER PHYSICS
================================================================
Containers must behave like heavy suspended objects.
Implement:
- Gravity.
- Mass.
- Momentum.
- Pendulum movement.
- Angular movement.
- Collision detection.
- Collision response.
- Wind resistance.
- Cable constraints.
- Load stabilization.
- Physical contact.
Containers should swing when:
- Trolley accelerates.
- Trolley brakes.
- Wind affects the load.
- Cable length changes.
- Operator makes abrupt movements.
The player must learn to compensate for container movement.
Different container masses must produce appropriate
physical behavior.
Never teleport a container into position.
================================================================
8. GROUND CREW AND SAFETY SYSTEM
================================================================
Ground crew members work aboard the container vessel.
They are responsible for preparing containers before
crane removal.
8.1 CREW BEHAVIOR
Crew members must:
- Walk around the ship.
- Receive assigned work areas.
- Approach assigned containers.
- Inspect securing equipment.
- Remove lashing equipment.
- Perform physical removal animations.
- Signal the crane operator.
- Move to safe locations.
- Coordinate loading operations.
8.2 CONTAINER CLEARANCE
Every container must have an individual clearance state.
Possible states:
SECURED
UNLASHING
PARTIALLY_RELEASED
CLEARED_FOR_LIFTING
HOOKED
SUSPENDED
TRANSFERRED
RELEASED
A container cannot be lifted while secured or partially
released.
The spreader must refuse to lock onto unauthorized
containers.
8.3 CREW SIGNALS
Implement recognizable visual signals:
- Ready to lift.
- Stop.
- Lower slowly.
- Raise.
- Move toward dock.
- Container landed.
- Area not clear.
Include optional radio communication.
8.4 SAFETY RULES
Record unsafe actions:
- Attempting unauthorized lifting.
- Lifting before crew clearance.
- Moving loads over crew members.
- Ignoring STOP signals.
- Releasing unsupported containers.
Safety violations can generate warnings and financial
penalties.
================================================================
9. REALISTIC CONTAINER LASHING SYSTEM
================================================================
Represent actual container securing equipment.
Include:
- Twistlocks.
- Lashing rods.
- Turnbuckles.
- Lashing bridges.
- Corner castings.
- Securing points.
Equipment must be visible on the ship and containers.
9.1 LASHING PROCEDURES
Ground crew must:
1. Receive an assigned work area.
2. Walk to the appropriate container.
3. Inspect securing equipment.
4. Remove the required restraints.
5. Complete removal animations.
6. Confirm the container is released.
7. Move to a designated safe location.
8. Signal the crane operator.
9.2 LASHING DEPENDENCIES
Securing equipment must respect container positions.
Crew members must not remove equipment that is
structurally inaccessible.
Some restraints can only be accessed after neighboring
containers have been removed.
9.3 LOADING PROCEDURES
When loading containers onto a ship, the ground crew must
perform the appropriate securing operations.
The container cannot be considered fully loaded until
required securing procedures are completed.
================================================================
10. CONTAINER SHIP AND CARGO SYSTEM
================================================================
Build realistic container vessels.
Ships must contain substantial cargo inventories.
Include:
- Multiple container bays.
- Multiple rows.
- Multiple stacking levels.
- Realistic deck layout.
- Cargo holds where appropriate.
- Ship bridge.
- Engine and accommodation superstructure.
- Lashing equipment.
- Realistic proportions.
10.1 CONTAINER TYPES
Support:
- 20-foot standard.
- 40-foot standard.
- 40-foot high cube.
- Refrigerated containers.
- Open-top containers.
- Tank containers.
- Flat-rack containers.
10.2 CONTAINER IDENTIFICATION
Every container has:
- Unique container ID.
- Shipping company.
- Container dimensions.
- Weight.
- Destination.
- Cargo classification.
- Current position.
- Condition.
- Handling state.
10.3 INDIVIDUAL CONTAINER STATE
Every container must be independently tracked.
Possible states:
SECURED
UNLASHING
CLEARED
HOOKED
SUSPENDED
IN_TRANSIT
ON_TRUCK
AT_DOCK
AWAITING_LOADING
BEING_LOADED
POSITIONED
BEING_SECURED
FULLY_SECURED
================================================================
11. REAL CARGO MANIFEST SYSTEM
================================================================
Every vessel must have a cargo manifest.
The manifest defines every container aboard the vessel.
Example:
CONTAINER ID: MSKU 482731-4
SIZE: 40 FT
WEIGHT: 28,400 KG
TYPE: STANDARD
DESTINATION: HOUSTON
LOCATION: BAY 12 / ROW 04 / TIER 06
CONDITION: GOOD
STATUS: SECURED
11.1 MANIFEST INFORMATION
Display:
- Total containers.
- Containers remaining.
- Container locations.
- Container weights.
- Container destinations.
- Clearance status.
- Loading assignments.
- Completed transfers.
11.2 MANIFEST FILTERING
Allow filtering by:
- Container ID.
- Bay.
- Row.
- Tier.
- Size.
- Container type.
- Clearance status.
The manifest must remain synchronized with the simulation.
11.3 CARGO GENERATION
Different vessels should have:
- Unique vessel identity.
- Different dimensions.
- Different capacity.
- Different cargo distribution.
- Different container weights.
- Different container types.
- Different loading requirements.
Cargo manifests should be generated with valid
stacking and placement constraints.
================================================================
12. CARGO DEPENDENCY AND UNLOADING SEQUENCES
================================================================
This is a critical gameplay mechanic.
The player must follow a realistic unloading sequence.
Containers cannot be removed in arbitrary order.
12.1 STACKING DEPENDENCIES
Implement a cargo dependency graph.
Containers supporting other containers cannot be removed
until all dependent upper containers have been removed.
Example:
          [ A ]
          [ B ]
          [ C ]
          [ D ]
Required unloading sequence:
A -> B -> C -> D
The player cannot remove D while A, B, or C remain above it.
12.2 MULTIPLE ROWS
The vessel contains multiple rows and bays.
The unloading system must consider:
- Vertical stacking.
- Adjacent container access.
- Lashing equipment.
- Ground crew access.
- Crane reach.
- Container weight.
- Spreader compatibility.
- Assigned cargo sequence.
12.3 NEXT CONTAINER SELECTION
The cargo management system determines the next eligible
container.
The ground crew prepares that container.
The player receives clearance only after the crew completes
the necessary operations.
The player cannot independently bypass the unloading plan.
12.4 LOADING DEPENDENCIES
Reloading must also respect cargo placement constraints.
The system must validate:
- Assigned position.
- Container dimensions.
- Container weight.
- Supporting containers.
- Stack height.
- Structural constraints.
- Required securing equipment.
Never allow placement into an unsupported position.
================================================================
13. TRUCK LOADING AND UNLOADING
================================================================
Containers are transferred between ships and trucks.
13.1 UNLOADING SEQUENCE
1. Truck arrives.
2. Truck positions trailer.
3. Crane picks up cleared container.
4. Player moves container toward dock.
5. Player lowers container.
6. Container is placed onto trailer.
7. Spreader unlocks.
8. Truck secures cargo.
9. Truck departs.
10. Another truck arrives.
13.2 LOADING SEQUENCE
1. Truck arrives with incoming container.
2. Truck positions trailer.
3. Player aligns spreader.
4. Player hooks container.
5. Player raises container.
6. Player moves toward ship.
7. Player positions container.
8. Player lowers container.
9. Spreader unlocks.
10. Ground crew secures container.
11. Manifest updates.
13.3 TRUCK BEHAVIOR
Implement:
- Realistic truck models.
- Container trailers.
- Wheel rotation.
- Steering.
- Acceleration.
- Braking.
- Driving paths.
- Arrival and departure animations.
Trucks must not depart before cargo transfer is complete.
================================================================
14. DAY AND NIGHT SHIFT SYSTEM
================================================================
There must be no countdown timer.
Implement a simulated clock.
Include:
- Sunrise.
- Daytime.
- Sunset.
- Nighttime.
- Dynamic sunlight.
- Changing shadows.
- Sky transitions.
- Clouds.
- Atmospheric lighting.
14.1 NIGHT SHIFT
Include:
- Crane-mounted floodlights.
- Dock floodlights.
- Ship deck lighting.
- Truck headlights.
- Interior cab lighting.
- Realistic illuminated areas.
- Shadows outside illuminated areas.
Nighttime must look and feel substantially different.
The player can continue working through the night.
================================================================
15. WIND AND WEATHER SYSTEM
================================================================
Implement dynamic environmental conditions.
15.1 WIND
Include:
- Variable wind direction.
- Variable wind speed.
- Random gusts.
- Container surface-area calculations.
- Wind resistance.
- Container sway.
Display wind speed and direction on the operator HUD.
Advanced cranes should compensate for wind more effectively.
15.2 WEATHER
Support:
- Clear skies.
- Overcast skies.
- Rain.
- Fog.
- Storm conditions.
Weather must influence the environment and operating
conditions.
Rain affects:
- Visibility.
- Sound.
- Window surfaces.
- Water surfaces.
- Environmental particles.
================================================================
16. FIXED-TIMESTEP PHYSICS ARCHITECTURE
================================================================
CRITICAL ENGINEERING REQUIREMENT:
The crane, hoist, cable, spreader, and suspended container
physics must operate independently of rendering frame rate.
Implement a fixed-timestep physics simulation.
Recommended configuration:
PHYSICS_FREQUENCY: 120 Hz
FIXED_DELTA_TIME: 1 / 120 seconds
Rendering operates independently.
The simulation must produce consistent physical behavior
regardless of whether the device renders at:
- 30 FPS.
- 60 FPS.
- 90 FPS.
- 120 FPS.
- Variable frame rates.
A device running at 30 FPS must not cause containers to
swing differently or crane braking distances to change
compared with a 60 FPS device.
16.1 ACCUMULATOR-BASED SIMULATION
Implement an accumulator-based simulation loop.
PSEUDOCODE:
accumulator += frameDeltaTime
while accumulator >= FIXED_DELTA_TIME:
    previousState = currentState
    sampleInput()
    updateCranePhysics(FIXED_DELTA_TIME)
    updateHoistPhysics(FIXED_DELTA_TIME)
    updateCablePhysics(FIXED_DELTA_TIME)
    updateContainerPhysics(FIXED_DELTA_TIME)
    updateAntiSway(FIXED_DELTA_TIME)
    updateCollisionDetection(FIXED_DELTA_TIME)
    updateConstraints(FIXED_DELTA_TIME)
    accumulator -= FIXED_DELTA_TIME
alpha = accumulator / FIXED_DELTA_TIME
render(interpolate(
    previousState,
    currentState,
    alpha
))
Use interpolation between simulation states for rendering.
Never use variable rendering delta directly in physics
calculations.
16.2 FRAME-TIME SPIKE PROTECTION
Prevent excessive simulation catch-up after:
- Browser tab suspension.
- Device performance drops.
- Temporary frame stalls.
- Operating system interruptions.
Requirements:
- Clamp unusually large frame deltas.
- Limit maximum physics steps per rendered frame.
- Prevent unlimited accumulator growth.
- Never advance physics using one unusually large timestep.
- Avoid unstable simulation behavior after interruptions.
If the browser tab becomes inactive, pause the simulation
safely.
Resume from the last valid simulation state.
Do not simulate several minutes of crane movement instantly
after a browser tab becomes active again.
16.3 SIMULATION STATE
Maintain explicit state for every physical object.
CRANE STATE:
- Trolley position.
- Trolley velocity.
- Trolley acceleration.
- Hoist position.
- Hoist velocity.
- Hoist acceleration.
- Braking state.
- Motor state.
CABLE STATE:
- Cable length.
- Cable velocity.
- Cable tension.
- Suspension position.
- Suspension velocity.
CONTAINER STATE:
- World position.
- Linear velocity.
- Linear acceleration.
- Rotation.
- Angular velocity.
- Angular acceleration.
- Mass.
- Dimensions.
- Wind exposure.
- Contact state.
SPREADER STATE:
- Position.
- Rotation.
- Alignment.
- Twistlock state.
- Connected container.
- Connection state.
All simulation state must be updated through the physics
engine.
================================================================
17. SUSPENDED LOAD PHYSICS
================================================================
Implement suspended containers using an appropriate
pendulum or constrained rigid-body model.
The suspended load must respond to:
- Trolley acceleration.
- Trolley deceleration.
- Hoist movement.
- Cable length changes.
- Wind forces.
- Container mass.
- Container orientation.
- External collisions.
The simulation must preserve momentum.
When the trolley stops, the container should continue
moving until physical forces and stabilization bring it
under control.
Container movement must not be artificially synchronized
with trolley movement.
Use physically meaningful parameters and units.
DISTANCE: METERS
TIME: SECONDS
MASS: KILOGRAMS
VELOCITY: METERS PER SECOND
ACCELERATION: METERS PER SECOND SQUARED
FORCE: NEWTONS
TORQUE: NEWTON-METERS
================================================================
18. ANTI-SWAY CONTROL SYSTEM
================================================================
Anti-sway must be implemented as an actual feedback control
system.
It must interact with the physical crane simulation.
It must NOT simply apply visual damping to container
rotation.
The system must detect suspended-load oscillation and
calculate corrective trolley movement.
18.1 CONTROLLER INPUTS
- Container position.
- Container velocity.
- Cable length.
- Trolley position.
- Trolley velocity.
- Estimated swing angle.
- Angular velocity.
- Wind disturbance.
- Crane operating limits.
18.2 CONTROLLER OUTPUTS
- Corrective trolley acceleration.
- Movement compensation.
- Stabilization commands.
The controller must respect:
- Maximum trolley speed.
- Maximum acceleration.
- Maximum braking.
- Motor limits.
- Crane operating constraints.
Anti-sway must never teleport the container or directly
force it into a desired position.
Stabilization must occur through physically valid crane
movement.
18.3 ANTI-SWAY LEVELS
LEVEL 0: MANUAL CONTROL
- No automatic stabilization.
- Operator compensates manually.
- Natural container oscillation.
LEVEL 1: BASIC ASSISTANCE
- Limited sway detection.
- Basic movement compensation.
- Reduced oscillation.
LEVEL 2: AUTOMATIC ANTI-SWAY
- Automatic swing detection.
- Corrective trolley movement.
- Improved stopping behavior.
LEVEL 3: ADVANCED LOAD CONTROL
- Predictive sway compensation.
- Improved positioning.
- Better wind compensation.
LEVEL 4: PRECISION POSITIONING
- Advanced predictive control.
- Dynamic stabilization.
- Precise container positioning.
- Minimal residual oscillation under normal conditions.
The same underlying physics must operate in every mode.
Only controller capabilities and parameters change.
================================================================
19. CRANE PROGRESSION AND PHYSICAL UPGRADES
================================================================
The player starts with an old, mechanically operated
gantry crane.
Crane upgrades must fundamentally change how the machine
operates.
Do not implement upgrades as cosmetic improvements or
simple percentage bonuses.
19.1 STARTING CRANE
Characteristics:
- Slow trolley movement.
- Slow hoisting.
- Basic mechanical braking.
- Limited lifting capacity.
- Noticeable container sway.
- Basic instrumentation.
- Poor nighttime lighting.
- No automatic anti-sway.
- Manual spreader alignment.
19.2 UPGRADE CATEGORIES
MOTORS:
- Acceleration.
- Maximum movement speed.
- Hoist speed.
- Load response.
BRAKING:
- Braking force.
- Stopping distance.
- Braking smoothness.
- Load stabilization.
HOIST:
- Lifting speed.
- Lowering speed.
- Cable control.
- Maximum operating load.
CABLE SYSTEM:
- Cable characteristics.
- Hoist responsiveness.
- Load handling.
- Maximum operating load.
SPREADER:
- Alignment assistance.
- Locking precision.
- Container compatibility.
- Twistlock response.
ANTI-SWAY:
- Basic assistance.
- Automatic stabilization.
- Predictive control.
- Advanced positioning.
OPERATOR CAB:
- Visibility.
- Instrumentation.
- Camera systems.
- Nighttime visibility.
LIGHTING:
- Floodlight coverage.
- Illumination distance.
- Nighttime visibility.
19.3 EXAMPLE CRANE CONFIGURATIONS
OLD CRANE:
Maximum trolley speed: 1.5 m/s
Maximum trolley acceleration: 0.20 m/s²
Maximum braking acceleration: 0.30 m/s²
Maximum hoist speed: 0.35 m/s
Anti-sway: MANUAL
INTERMEDIATE CRANE:
Maximum trolley speed: 2.5 m/s
Maximum trolley acceleration: 0.45 m/s²
Maximum braking acceleration: 0.65 m/s²
Maximum hoist speed: 0.65 m/s
Anti-sway: ASSISTED
MODERN CRANE:
Maximum trolley speed: 4.0 m/s
Maximum trolley acceleration: 0.80 m/s²
Maximum braking acceleration: 1.00 m/s²
Maximum hoist speed: 1.00 m/s
Anti-sway: AUTOMATIC
These are illustrative balancing values, not mandatory
real-world equipment specifications.
The physics engine must load the current crane configuration
and apply those values to the simulation.
19.4 CRANE MODEL PROGRESSION
Allow the player to purchase entirely different crane models.
Each crane should have:
- Different structural appearance.
- Different operator cab.
- Different motors.
- Different lifting capacity.
- Different braking characteristics.
- Different spreader systems.
- Different stabilization technology.
- Different instrumentation.
The player must immediately notice the difference.
19.5 UPGRADE TRADE-OFFS
Advanced equipment should not eliminate every challenge.
Examples:
- Faster cranes require good operator coordination.
- Heavy loads require careful braking.
- Strong winds still affect suspended containers.
- Longer cable lengths can increase swing.
- Anti-sway cannot eliminate every physical disturbance.
================================================================
20. INPUT PROCESSING ARCHITECTURE
================================================================
Keyboard, mouse, touchscreen joysticks, and gamepads must
feed one shared crane control interface.
Convert input into normalized commands.
CRANE INPUT:
trolleyHorizontal: -1.0 to 1.0
trolleyVertical: -1.0 to 1.0
hoist: -1.0 to 1.0
emergencyStop: boolean
spreaderLock: boolean
spreaderUnlock: boolean
Sample input at the physics timestep.
Use appropriate input smoothing and acceleration limits.
Do not introduce excessive input latency.
Releasing a joystick should return its command to neutral.
The crane must decelerate according to its actual braking
characteristics rather than instantly stopping.
================================================================
21. RENDERING INTERPOLATION
================================================================
Rendering must interpolate between previous and current
physics states.
Interpolate:
- Trolley position.
- Hoist position.
- Cable length.
- Spreader position.
- Container position.
- Container rotation.
Use quaternion interpolation for rotation.
Rendering interpolation must never modify physics state.
Three.js objects are visual representations only.
Never use Three.js transforms as the source of truth for
simulation calculations.
================================================================
22. SOUND DESIGN
================================================================
Implement positional audio where appropriate.
Include:
- Crane motors.
- Hoist motors.
- Cable movement.
- Spreader locking.
- Twistlock engagement.
- Container impacts.
- Truck engines.
- Truck air brakes.
- Backup alarms.
- Ground crew radio.
- Ship horns.
- Wind.
- Rain.
- Industrial ambience.
Audio should respond to actual simulation events.
================================================================
23. ECONOMY AND CAREER PROGRESSION
================================================================
The player earns money for successfully handling containers.
Earnings should reflect:
- Containers landed.
- Container size.
- Handling accuracy.
- Safe operation.
- Productivity.
- Completed ship operations.
Penalties include:
- Damaged containers.
- Dropped containers.
- Collision damage.
- Improper lifting.
- Ignoring crew instructions.
- Unsafe operation.
There must be no artificial countdown forcing the player
to rush.
23.1 CAREER PROGRESSION
The player starts with an older crane.
Earn money to purchase:
- Motor upgrades.
- Braking upgrades.
- Hoist upgrades.
- Cable upgrades.
- Spreader upgrades.
- Anti-sway technology.
- Better instrumentation.
- Improved lighting.
- Entirely new crane models.
Persist progression locally.
================================================================
24. USER INTERFACE
================================================================
Create a professional industrial operator interface.
The interface should resemble actual industrial equipment.
24.1 OPERATOR HUD
Display:
- Crane status.
- Hoist height.
- Trolley position.
- Container identification.
- Container weight.
- Spreader lock status.
- Wind speed and direction.
- Current time.
- Current earnings.
- Containers handled.
- Ground crew clearance.
- Ship progress.
- Anti-sway status.
24.2 CARGO MANIFEST
Provide an accessible manifest interface.
Allow the player to inspect and filter vessel cargo.
24.3 MOBILE INTERFACE
Include:
- Two large virtual joysticks.
- Accessible interaction buttons.
- Responsive HUD.
- Touch-friendly controls.
- Adjustable sensitivity.
24.4 DESKTOP INTERFACE
Support:
- Keyboard.
- Mouse.
- Optional gamepad.
- Configurable key bindings.
================================================================
25. GAME STATES AND MENUS
================================================================
MAIN MENU:
- Start shift.
- Continue career.
- Crane upgrades.
- Career statistics.
- Settings.
GAMEPLAY:
- Active crane operation.
- Ground crew coordination.
- Truck transfers.
- Cargo operations.
PAUSE:
- Resume.
- Restart shift.
- Settings.
- Main menu.
CAREER STATISTICS:
- Total containers moved.
- Ships unloaded.
- Ships loaded.
- Ship turnarounds.
- Total earnings.
- Damage costs.
- Safety violations.
- Operating hours.
- Handling accuracy.
Persist career progress locally.
================================================================
26. COMPLETE GAMEPLAY LOOP
================================================================
A complete gameplay session should operate as follows.
1. Player starts a shift.
2. Player enters the operator cab.
3. A fully loaded ship is waiting.
4. Player opens the cargo manifest.
5. The unloading system identifies the next eligible
   container.
6. Ground crew approaches the assigned container.
7. Crew removes required lashing equipment.
8. Crew moves to a safe position.
9. Crew signals clearance.
10. Player positions the spreader.
11. Player lowers the cable.
12. Player aligns the spreader.
13. Player locks the twistlocks.
14. Player raises the container.
15. Container develops realistic swing.
16. Player compensates for movement.
17. Anti-sway assists according to crane capability.
18. Player moves the container toward the dock.
19. A truck positions underneath.
20. Player lowers the container.
21. Player releases the spreader.
22. Truck secures cargo and departs.
23. Cargo manifest updates.
24. Ground crew prepares the next container.
25. Repeat until the ship is empty.
RELOADING:
26. Incoming trucks begin arriving.
27. Player receives the incoming cargo manifest.
28. Player picks up containers from trailers.
29. Player moves containers toward assigned positions.
30. Player places containers into valid ship positions.
31. Ground crew secures containers.
32. Cargo manifest updates.
33. Repeat until the ship is completely loaded.
COMPLETION:
34. Verify the entire cargo manifest.
35. Confirm all required securing operations.
36. Complete the ship turnaround.
37. Calculate earnings and statistics.
38. Make the next vessel available.
There is no countdown timer.
The player works at their own pace.
================================================================
27. SIMULATION MODULE ARCHITECTURE
================================================================
Implement the following independent systems.
CraneSystem
- Crane movement.
- Hoist operation.
- Trolley operation.
- Braking.
- Crane configurations.
SpreaderSystem
- Spreader alignment.
- Twistlock operation.
- Container connection.
- Container release.
PhysicsSystem
- Fixed timestep.
- Gravity.
- Mass.
- Suspended load simulation.
- Pendulum movement.
- Wind forces.
- Collision detection.
- Constraints.
AntiSwaySystem
- Swing detection.
- Movement compensation.
- Predictive stabilization.
- Crane-specific control levels.
LashingSystem
- Lashing equipment.
- Restraint dependencies.
- Removal operations.
- Securing operations.
GroundCrewSystem
- Crew movement.
- Work assignments.
- Animations.
- Safety positioning.
- Signals.
CargoManifestSystem
- Container identification.
- Cargo inventory.
- Cargo positions.
- Destination information.
- Loading assignments.
CargoDependencySystem
- Vertical stacking dependencies.
- Access validation.
- Unloading order.
- Loading validation.
TruckSystem
- Truck spawning.
- Trailer positioning.
- Container transfer.
- Departure and arrival.
EnvironmentSystem
- Day/night cycle.
- Sunlight.
- Floodlights.
- Weather.
- Wind.
CareerSystem
- Earnings.
- Damage costs.
- Crane purchases.
- Equipment upgrades.
- Career statistics.
InputSystem
- Keyboard input.
- Mouse input.
- Touch input.
- Gamepad input.
- Shared crane control interface.
AudioSystem
- Positional audio.
- Mechanical sound effects.
- Environmental audio.
- Radio communication.
SaveSystem
- Career persistence.
- Crane configuration.
- Financial progression.
- Career statistics.
- Current operation state.
All systems must communicate through clearly defined
interfaces and events.
Avoid tightly coupling rendering to gameplay logic.
================================================================
28. AUTOMATED PHYSICS AND GAMEPLAY TESTING
================================================================
Implement automated tests.
TEST A: FRAME RATE INDEPENDENCE
Run identical operations at:
30 FPS
60 FPS
90 FPS
120 FPS
Expected:
Equivalent simulation outcomes within defined numerical
tolerances.
TEST B: SUSPENDED LOAD
Accelerate trolley and stop.
Expected:
Container continues swinging due to momentum.
TEST C: ANTI-SWAY
Compare enabled and disabled modes.
Expected:
Automatic anti-sway measurably reduces oscillation through
corrective trolley movement.
TEST D: CONTAINER MASS
Repeat operations with different container masses.
Expected:
Behavior reflects mass, dimensions, and wind exposure.
TEST E: CABLE LENGTH
Change suspension length.
Expected:
Pendulum behavior changes appropriately.
TEST F: FRAME-TIME INTERRUPTION
Simulate browser frame stalls.
Expected:
Simulation remains stable without large physics timesteps
or unlimited catch-up.
TEST G: CRANE UPGRADES
Compare different crane configurations.
Expected:
Acceleration, speed, braking distance, hoist performance,
and anti-sway behavior differ.
TEST H: SECURED CONTAINER
Attempt to hook an uncleared container.
Expected:
Spreader refuses to lock.
TEST I: STACKING DEPENDENCIES
Attempt to remove a lower container with cargo above it.
Expected:
Operation rejected.
TEST J: TRUCK TRANSFER
Place container onto trailer.
Expected:
Correct placement, release, truck departure, manifest
update.
TEST K: COMPLETE SHIP TURNAROUND
Unload and reload an entire vessel.
Expected:
All cargo dependencies and securing operations respected.
TEST L: NIGHT SHIFT
Continue operations after sunset.
Expected:
Floodlights, shadows, and visibility change appropriately.
================================================================
29. DEVELOPMENT STAGES
================================================================
Build the game incrementally.
Do not attempt to build every feature simultaneously.
STAGE 1: PHYSICS FOUNDATION
Build a simple crane test environment.
Implement:
- Fixed 120 Hz physics.
- Physics accumulator.
- Trolley movement.
- Hoist movement.
- Cable constraints.
- Suspended container.
- Pendulum physics.
- Braking.
- Wind forces.
- Basic anti-sway.
- Rendering interpolation.
- Automated physics tests.
The test environment should allow the player to operate
the crane before the full port is constructed.
STAGE 2: OPERATOR CAB AND CONTROLS
Implement:
- 3D operator cab.
- Elevated camera.
- Two joysticks.
- Keyboard controls.
- Touch controls.
- Instrumentation.
- Spreader operation.
STAGE 3: SHIP AND CARGO
Implement:
- Container ship.
- Cargo layout.
- Container models.
- Cargo manifests.
- Container dependencies.
- Stacking rules.
- Cargo placement validation.
STAGE 4: GROUND CREW AND LASHING
Implement:
- Ground crew models.
- Crew movement.
- Lashing equipment.
- Removal animations.
- Clearance signals.
- Safety rules.
- Loading securing operations.
STAGE 5: TRUCK OPERATIONS
Implement:
- Truck models.
- Trailer positioning.
- Container transfers.
- Truck arrival and departure.
- Cargo staging.
STAGE 6: COMPLETE SHIP OPERATIONS
Implement:
- Full unloading.
- Full reloading.
- Cargo manifests.
- Realistic work sequences.
- Complete ship turnaround.
STAGE 7: ENVIRONMENT
Implement:
- Day/night cycle.
- Dynamic sunlight.
- Floodlights.
- Wind.
- Weather.
- Rain.
- Fog.
- Water.
- Environmental audio.
STAGE 8: CAREER AND PROGRESSION
Implement:
- Earnings.
- Damage penalties.
- Crane upgrades.
- Different crane models.
- Anti-sway progression.
- Career statistics.
- Persistent saves.
STAGE 9: POLISH AND OPTIMIZATION
Implement:
- Advanced lighting.
- Better animations.
- Improved sound.
- Performance optimization.
- Mobile optimization.
- Settings.
- Accessibility.
================================================================
30. FINAL ACCEPTANCE CRITERIA
================================================================
The finished game must be a complete playable simulator.
The player must be able to:
1. Start a shift.
2. Enter the operator cab.
3. View a large realistic container ship.
4. Inspect the cargo manifest.
5. Identify the next eligible container.
6. Watch ground crew remove lashing equipment.
7. Receive container clearance.
8. Operate two independent joysticks.
9. Lower the spreader.
10. Align and lock twistlocks.
11. Lift a container.
12. Experience realistic suspended-load physics.
13. Compensate for container swinging.
14. Use anti-sway technology when available.
15. Transfer containers onto trucks.
16. Watch trucks depart.
17. Follow the complete unloading sequence.
18. Empty the entire vessel.
19. Receive incoming cargo.
20. Load containers onto the ship.
21. Respect cargo stacking and placement dependencies.
22. Watch ground crew secure containers.
23. Complete a full ship turnaround.
24. Earn money.
25. Purchase equipment upgrades.
26. Experience actual physical differences between cranes.
27. Operate during daytime and nighttime.
28. Experience changing wind and weather conditions.
29. Save and resume career progression.
================================================================
31. FINAL DEVELOPMENT DIRECTIVE
================================================================
Build a genuine industrial crane simulator.
Prioritize simulation accuracy, interconnected systems,
and believable equipment behavior.
The crane must feel massive.
The containers must feel heavy.
The operator cab must feel authentic.
The ground crew must perform actual work.
The lashing system must enforce proper procedures.
The cargo manifest must determine what can be moved.
The dependency system must enforce realistic unloading
and loading sequences.
The anti-sway system must physically influence crane
movement.
Crane upgrades must change the actual simulation
parameters and handling characteristics.
The physics engine must operate independently of rendering.
The player must feel the difference between operating
an old mechanical crane and a modern electronically
controlled crane.
Do not replace important gameplay mechanics with scripted
animations or automatic actions.
Do not fake physical behavior using visual effects.
Build the simulation first, validate its behavior, then
integrate the complete visual environment.
The ultimate objective is to create an immersive,
high-quality, long-term crane operation simulator where
the player's equipment, skills, and responsibilities
evolve throughout their career.
================================================================
                       END OF SPECIFICATION
================================================================
================================================================
32. ARCHITECTURAL DECISIONS AND SPECIFICATION RESOLUTION
================================================================
These decisions resolve ambiguities in the original
specification.
They are authoritative and override conflicting or
duplicated requirements elsewhere in the document.

32.1 CONTAINER STATE MACHINE
Use one authoritative container lifecycle state machine.
The canonical states are:
SECURED
UNLASHING
CLEARED
HOOKING
HOOKED
SUSPENDED
IN_TRANSIT
PLACED
RELEASED
AWAITING_TRUCK
ON_TRUCK
AWAITING_LOADING
BEING_LOADED
POSITIONED
SECURING
FULLY_SECURED
Do not maintain separate conflicting container state lists.
Maintain independent properties for:
- Lashing status.
- Spreader connection status.
- Physical location.
- Cargo assignment.
- Damage condition.
Physical placement and spreader release are separate
operations.
For example, a container can be physically placed on a
truck while the spreader remains connected.
Validate every state transition.

32.2 CRANE BALANCE PARAMETERS
The values in Section 19.3 are initial gameplay balancing
targets.
They are not immutable specifications or verified
real-world crane performance specifications.
All parameters must be configurable.
Crane upgrades must modify the actual simulation.
Include:
- Maximum trolley speed.
- Acceleration.
- Braking acceleration.
- Hoist speed.
- Maximum lifting capacity.
- Motor characteristics.
- Anti-sway capability.
- Spreader capability.
Use consistent SI units.
Allow balancing changes without modifying physics code.

32.3 PHYSICS SANDBOX
The Stage 1 physics environment must exist inside the
main game project.
It must use the exact same production simulation modules
as the final game.
Do not create a throwaway physics prototype.
Include:
- Functional crane.
- Operator cab.
- Two joysticks.
- Suspended container.
- Adjustable container mass.
- Adjustable cable length.
- Wind simulation.
- Anti-sway controls.
- Physics telemetry.
- Frame-rate simulation.
- Automated physics tests.
Retain the sandbox as a permanent development environment.

32.4 CRANE GENERATIONS AND ANTI-SWAY
Generation 1: Legacy Mechanical
Anti-sway Level 0: Manual.
Generation 2: Refurbished
Anti-sway Level 1: Basic assistance.
Generation 3: Modern
Anti-sway Level 2: Automatic stabilization.
Generation 4: Advanced
Anti-sway Level 3: Predictive control.
Generation 5: Premium
Anti-sway Level 4: Precision positioning.
Ship-to-shore crane types (boom configuration and size class):
Generation 1: Articulated-Boom Panamax (13 rows).
Generation 2: Raised-Boom Post-Panamax (18 rows).
Generation 3: Super Post-Panamax (22 rows).
Generation 4: Megamax 24-Row.
Generation 5: Megamax 26-Row.
Every crane has spring-applied holding brakes on the hoist,
trolley and gantry drives (they release before motion, set after
stopping, grip on an emergency stop and slip if overpowered) and a
hoist emergency drum brake that trips on emergency stop, rope
overspeed or brake slip.
Anti-sway technology must also be independently upgradeable.
Physical crane capabilities must limit the effectiveness
of installed upgrades.
Do not allow electronics upgrades to overcome structural,
motor, braking, or lifting limitations.

32.5 WEBGPU AND WEBGL PARITY
WebGPU is the preferred high-fidelity renderer.
WebGL is the compatibility renderer.
Both must use the same:
- Simulation.
- Physics.
- Gameplay logic.
- Animation state.
- Cargo systems.
- Input systems.
- Progression systems.
WebGL may reduce:
- Shadow quality.
- Reflection quality.
- Lighting complexity.
- Particle counts.
- Texture resolution.
- Environmental detail.
- Render resolution.
WebGL must preserve the game's visual identity.
Do not intentionally make the fallback look dramatically
worse.
Implement automatic quality selection and manual graphics
settings.

32.6 FINAL AUTHORITY
Where an earlier section conflicts with this section,
Section 32 takes precedence.
Do not independently reinterpret these decisions.
Implement them consistently throughout the project.
================================================================
                END OF SPECIFICATION RESOLUTION
================================================================
