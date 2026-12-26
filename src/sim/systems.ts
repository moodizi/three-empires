import { nextRandom } from "../core/rng";
import type { System } from "./types";

/** M0 placeholder: gives the determinism harness real RNG consumption. Replaced by the provincial model in M2. */
export const stabilityDrift: System = {
  name: "stabilityDrift",
  run(state) {
    for (let i = 0; i < state.provinceCount; i++) {
      const delta = Math.floor(nextRandom(state) * 3) - 1;
      state.provinceStability[i] = Math.max(0, Math.min(100, state.provinceStability[i]! + delta));
    }
  },
};

/** Fixed execution order. Every system reads/writes WorldState only. */
export const SYSTEMS: System[] = [stabilityDrift];
