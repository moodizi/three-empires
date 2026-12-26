# THREE EMPIRES: architecture decisions

## Layers (dependencies point downward only)
    ui / render   (browser now; Tauri, Capacitor or Godot later)
        |  commands in, snapshots/events out
    sim (src/sim) + core (src/core) + persist (src/persist)   <- portable, pure logic
        |
    data/*.json   (engine-neutral history database, versioned schema)

`platform/` holds interfaces (SaveStore, AssetLoader) that each host implements.

## Hard rules (enforced by `npm run lint:boundaries` and tsconfig.sim.json, which has no DOM types)
- core/sim/persist: no window/document/Worker/IndexedDB/fetch/timers, no Date.now or Math.random, no imports from ui/render/platform.
- All randomness via src/core/rng.ts, whose state lives inside WorldState.
- State is plain data (numbers, strings, typed arrays), indexed by integer id. Sizes come from data, with no hard-coded province limit.
- Saves carry schemaVersion; every bump adds a migration in persist/save.ts.

## Decisions
- D1 TypeScript, built by GitHub Actions (iPhone-friendly). Engine-neutral so the sim can be ported to C# or embedded.
- D2 Daily tick, fixed 365-day calendar, tick 0 = 1 Jan 610.
- D3 Engine path: TS + Canvas/WebGL PWA -> Tauri/Capacitor wrappers -> optional Godot front-end reusing the JSON data. Unity is not planned.
- D4 Map is data (polygons, adjacency, terrain), not a drawing; the renderer is replaceable.

## Status
M0 foundation: done and tested (determinism, save/load, boundaries, 5000-province scaling).
M1 map: coastline v0 only (tools/geo); province boundaries not yet built.
