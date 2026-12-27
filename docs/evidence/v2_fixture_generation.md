# Genuine v2 save fixtures (tests/fixtures/saves/v2_*.json)

Produced by the **pre-M2 code on `main` (dd87712)**, not hand-written and not by M2 code.

1. `git worktree add -f /tmp/v2tree main`  (schema-2 code; `STATE_SCHEMA_VERSION` = 2)
2. `tsx docs/evidence/v2_fixture_generator.mts.txt` (rename to .mts; paths point at /tmp/v2tree and the te-repo fixture dir). It plays the old game: save at tick 0; advance 400 ticks, save; advance 20 more years, close one trade edge, advance 180 more years, save (5 Feb 811 AD).
3. Each file has `schemaVersion: 2` in both envelope and state, no `econ` block, and a random-walk `provinceStability`.
The v2 `stabilityDrift` consumed RNG, so these fixtures carry a non-trivial `rngState`; that is what the RNG tests rely on.
