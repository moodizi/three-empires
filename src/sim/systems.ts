import type { System } from "./types";

/** Systems that need no map data. The provincial economy and trade systems are data-driven and are created by the host
 *  (createEconomySystem / createTradeSystem) and appended in a fixed order: economy first, then trade (see app/game.ts). */
export const SYSTEMS: System[] = [];
