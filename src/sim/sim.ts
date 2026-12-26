import { SYSTEMS } from "./systems";
import type { Command, SimEvent, System, WorldState } from "./types";

export function applyCommand(state: WorldState, cmd: Command, events: SimEvent[]): boolean {
  switch (cmd.type) {
    case "SET_OWNER": {
      if (cmd.province < 0 || cmd.province >= state.provinceCount) return false;
      const from = state.provinceOwner[cmd.province]!;
      if (from === cmd.owner) return false;
      state.provinceOwner[cmd.province] = cmd.owner;
      events.push({ type: "OWNER_CHANGED", tick: state.tick, province: cmd.province, from, to: cmd.owner });
      return true;
    }
    case "SET_EDGE_CLOSED": {
      if (cmd.edge < 0 || cmd.edge >= state.trade.edgeCount) return false;
      state.trade.closed[cmd.edge] = cmd.closed ? 1 : 0;
      return true;
    }
  }
}

/** Advance the world by one day. Pure with respect to the outside world: same state + commands => same result. */
export function step(state: WorldState, commands: Command[] = [], systems: System[] = SYSTEMS): SimEvent[] {
  const events: SimEvent[] = [];
  for (const c of commands) applyCommand(state, c, events);
  for (const s of systems) s.run(state, events);
  state.tick++;
  return events;
}

export function run(state: WorldState, ticks: number, systems: System[] = SYSTEMS): SimEvent[] {
  const all: SimEvent[] = [];
  for (let i = 0; i < ticks; i++) all.push(...step(state, [], systems));
  return all;
}
