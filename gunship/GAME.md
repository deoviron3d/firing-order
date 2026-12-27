# Gunship RTS: game spec

Working title. You fly the guns of an AC-130 over a scale-model battlefield while
your ground force fights under it, mostly on its own. You give broad orders and
decide where the big shells land.

**Look:** Defilade-style high isometric diorama; Modern Warfare (2019) mood.
Inspiration only: all names, models, voices and UI are original.

**Not this:** a base-building click race, a flight simulator, or multiplayer.
**It has failed if** the guns feel weightless, units need babysitting, or an iPhone stutters.

## Platform

- TypeScript (strict), Three.js on WebGL2, Vite. Static site, no server.
- iPhone Safari (landscape first, portrait usable) and desktop Chrome/Safari/Firefox/Edge.
- Target 60 fps on both. Reference phone: iPhone 13.
- No downloaded art or recorded audio. Models are voxels from code; sound is WebAudio synthesis.

## Structure

- `sim/`: fixed 30 Hz, seeded, deterministic. No Three.js or DOM imports, so it runs in Node tests.
- `render/`: reads sim state and interpolates. Never changes it.
- `audio/`, `ui/`, `input/`: consume sim events; input issues commands.
- One command queue for player, AI and tests.
- Units are metres, seconds and m/s. Map is 512 x 512 m on a 2 m height grid.

## Two views, one battle

| | Command view | Gun view |
|---|---|---|
| Camera | High isometric; pan, zoom, rotate | From the aircraft, left-hand orbit |
| Job | Order squads, place buildings | Aim, choose gun, fire |
| Image | Color, graded | White-hot, black-hot, night, color |

Switch at any time; the battle never pauses for it. Orbit centre follows a point the player sets.

## AC-130

Orbit: radius 420 m, altitude 380 m, 90 s per lap. Values are tuned for the small map, not real performance.

| Gun | Rate | Magazine / reload | Speed | Splash | Best against |
|---|---|---|---|---|---|
| 25 mm | 1800 rpm | 150 / 5 s | 1000 m/s | 2 m | Infantry, trucks |
| 40 mm | 120 rpm | 12 / 6 s | 600 m/s | 6 m | Light armor, squads |
| 105 mm | single | 1 / 7 s | 380 m/s | 16 m | Armor, buildings |

- Shells are simulated: gravity and travel time. No hitscan. Fire control lays off the aircraft's own speed; drop and target lead are the gunner's job.
- Reticle shows the raw aim point; a second pip shows predicted impact and time to impact.
- Damage falls from full at the centre to zero at the splash edge. Cover and buildings block it.
- Each gun has its own recoil, spread, heat, tracers and camera shake. Guns reload while others fire.
- **Danger close:** friendlies inside 2x splash raise a warning. The first 105 mm trigger is held; a second press confirms.
- **Rules of engagement:** friendlies carry strobes, visible in every mode. Civilians have none.
  Harm costs score and command points. Three civilian deaths or six friendly deaths by your guns ends the mission.
- **Fuel:** 8 minutes on station, then 60 s away to refuel. Leaving early shortens the trip.
- **Countermeasures:** 3 flare salvos, one recharging every 45 s. Good timing defeats a missile; early or late does not.
- **Aircraft damage:** 100 hull. Hits also disable a random gun for 15 s. Zero hull loses the mission.

Thermal is a real render mode: heat per object (people, engines, fresh craters, fires) that cools
over time, not a gray filter. Smoke hides less in thermal than in color.

## Ground war

- **Orders:** move, attack, hold, suppress, retreat. Given to a squad or a selection. Nothing finer.
- **The AI does the rest:** paths, spacing, cover, flanks, target choice, bounding, falling back.
- **Units:** rifle squad (6), MG team (3), AT team (2), engineers (4), truck, APC, tank, mortar team.
- **Cover:** none, light, heavy, garrisoned. Directional, read from terrain, craters, trenches and walls.
- **Suppression** 0-100 per squad: over 50 slows and spoils aim; over 80 pins. Decays out of fire.
- **Morale** 0-100: falls with losses, nearby big blasts and isolation; rises near leaders and base. Under 20 routs.
- **Fog of war:** unseen, explored, visible. Squads reveal in line of sight; the gunship reveals what its sensor points at.
- **Capture points:** 5 per map. Holding them pays supply. Contested points pay nobody.
- **Resources:** supply (units, buildings) and command points (artillery, reinforcement drops).
- **FOB:** HQ, barracks, motor pool, mortar pit, sandbags, trenches. Engineers build and repair.
- **Artillery:** both sides, with whistle and ground marker before impact.
- **Enemy AA:** ZU-style guns (short range, tracers), MANPADS (one missile, flares beat it),
  radar SAM (must be killed or avoided). Each gives a warning before it can hurt you.
- **Minimap:** units, fog, points, AA range rings, aircraft position, tap to move camera.

Enemy commander uses the same orders and economy as the player, without seeing through fog.

## Destruction

- Terrain craters change the height grid, the mesh, path cost and cover.
- Buildings are voxel chunks with health; unsupported chunks fall. Collapse harms occupants and leaves rubble cover.
- Debris is instanced and pooled. Old debris freezes, then merges or disappears by quality tier.
- Smoke drifts with wind, blocks sight in the sim and casts shade. Fires burn, light the scene and spread a little.

## Missions

1. **First Light:** training. Thermal, three guns, no AA.
2. **Overwatch:** protect a convoy through a town with civilians.
3. **Hill 402:** capture and hold points; build the FOB.
4. **Blackout:** night, heavy AA; ground force clears it so you can return.
5. **Skirmish:** seeded procedural map (town, farmland, ridge), time, weather, difficulty.

A generated map must have HQs that can reach every point; reject and reseed if not.

## Presentation

- Gritty, desaturated, dusty. Side colors stay readable at the furthest zoom without the HUD.
- Infantry are voxel figures with layered procedural motion: gait from real speed, foot planting,
  lean, aim offset, recoil, flinch, prone, vault, varied falls. Instanced, never individual skinned meshes.
- One shadow map: both views look down a narrow lens, so cascades would add passes without adding detail.
- HDR, ACES grade, bloom, grain, vignette, sun shadows fitted to the view, height fog with light shafts.
- Muzzle flashes and blasts light the scene from a pooled set of real lights; the rest is emissive spill.
- **Mobile "RTGI" is faked:** a coarse probe grid baked at load, relit locally by blasts and fire. Never claimed as ray tracing.
- HUD: thin monochrome gun-camera symbology; plain readable command panel. No gore.

## Atmosphere

One set of plain numbers (`src/render/atmos.ts`) drives the whole look. Missions pick one from their
time and weather; the editor changes any of it live. It never touches the simulation.

- **Sky:** 24-hour clock moves sun and moon. Scattered sky, stars, drifting clouds that shade the ground and cut the fog.
- **Fog:** marched through a volume with height, patches, dust, sun shafts, cloud gaps and light from blasts and fires.
- **Smoke:** a map-wide grid holds battle smoke, spreads it and carries it on the wind.
- **Fire light:** the brightest lights cast shadows traced through a roof-height map, reflect in puddles and light smoke, fog and rain.
- **Probes:** 64 x 64 live grid. Sun and fire light pick up ground and wall colour and pass to neighbours.
- **Weather:** rain, splashes, wet ground, dust, ash and embers in one draw call.
- **Camera:** auto exposure measured on the GPU, bloom, split tone, grain, vignette. Sensors: night, white hot, black hot, fusion.
- **Low tier:** quarter-size fog with 8 steps, 3 bloom levels, one shadowed blast light, 500 weather particles.

## Quality scaling

Phones start at Medium, desktops at High. The game then follows measured frame time: after 1 s
above 18 ms it lowers resolution, then the tier; after 10 s of steady frames with CPU to spare it steps back up. Players can lock it.

| | Low | Medium | High |
|---|---|---|---|
| Pixel ratio | 1.0 | 1.5 | 2.0 |
| Shadow map | 1024, every other frame | 2048 | 4096, terrain casts too |
| Fog | 8 steps, quarter res | 16 steps, half res | 32 steps, half res |
| Particles | 600 | 2000 | 6000 |
| Dynamic lights | 2 | 4 | 8 |
| Rain, dust | 500 | 1800 | 4500 |
| Blast shadows | 1 light | 1 light | 2 lights |
| Post | grade, grain, small bloom | full bloom | + AO |

Phone budget: under 150 draw calls, 400k triangles, 6 ms sim tick, 2 MB gzipped, and no allocation in hot loops.

## Controls

| | Touch | Mouse and keyboard |
|---|---|---|
| Camera | 1-finger pan, pinch, 2-finger twist | WASD / edge, wheel, Q/E |
| Select | tap; long-press drag for box | click; drag box |
| Order | order button, then tap ground | right click = smart order; 1-5 orders |
| Aim | drag anywhere on the left | mouse |
| Fire / gun | right thumb button / gun strip | hold left / 1-3 |
| View / sensor / flares | buttons | Tab / T / F |

Touch targets are at least 44 px and stay inside safe areas. Audio unlocks on the first tap.

## Audio

All synthesized. Sound reaches the listener at 343 m/s, so flash comes first and thump later.
Gun view hears cabin drone, gun report, shell casing and breech; impacts arrive late and muffled.
Layers: guns, shell whistle, blasts, fire, engines, missile and stall warnings, radio.
Radio is short procedural callouts as text with radio-filtered blips; browser speech is an
optional setting because voices differ by device. Music tension follows threat, losses and incoming missiles.

## Phases

Each ends with a clean build, passing tests, a screenshot in `proof/`, and a playable build. A failed gate stops the work.

| Phase | Contents | Gate |
|---|---|---|
| 1 | Orbit, gun view, 3 guns, ballistics, targets, thermal/night/color, touch, basic sound | Impact within 1 m of the predicted pip; targets die; 4 sensor images |
| 2 | Squads, vehicles, orders, AI, cover, suppression, morale, fog, minimap, points, supply, FOB | AI vs AI finishes a match unattended; same seed gives same result |
| 3 | Craters, trenches, collapse, smoke, fireballs, fire | Crater changes path and cover; smoke blocks sight; pools never overflow |
| 4 | AA, flares, fuel, artillery, rules of engagement, missions, procedural maps | Every mission can be won and lost; 100 seeds all valid |
| 5 | Lighting, fog, probes, grade, full audio, auto quality | Budgets met; tier changes under load; no errors in a 10-minute simulated soak |
| 6 | Atmosphere: clock, sky, volume fog, live lights and probes, weather, grade, fusion sensor, editor | Looks save and reopen exactly; a full day has no jumps or black frames; phone budgets hold |

Frame rate on a real iPhone can only be confirmed by a person holding one. Automated runs report
draw calls, triangles and sim time, and never claim 60 fps from a software renderer.
