# Trade network: dynamic routes (M1 candidate)

Principle: there is no permanent "Silk Road". There are route **families** (silk_hexi, silk_north, silk_south, monsoon, gulf, red_sea, ...) made of edges between trade nodes. Routes are *computed*, weekly, from current conditions.

## Static topology (data/trade/graph.json, built by tools/build_trade.py)
95 nodes (each linked to a province), 138 edges (39 sea), 75 families. Edge: distance, difficulty, base cost, capacity, monsoon/season masks per direction, confidence, note.

## Dynamic state (WorldState.trade, saved)
Per edge: security, infra, closed, flow, routeSig.

## Weekly update (src/sim/trade.ts)
- security = min stability of the endpoint provinces (war/unrest -> raiding risk).
- cost = base x (1 + 3 x insecurity) x (1.5 - infra/100) x season (x4 outside window) x (1 + load^2).
- Each demand (from, to, volume) is routed in 8 chunks via Dijkstra; load raises cost, so flow splits across alternatives.
- Closed edges (command SET_EDGE_CLOSED, e.g. war/blockade) are impassable.
- Infrastructure grows on busy edges and decays on idle ones, so shifted routes become durable.
- TRADE_ROUTE_SHIFT event when a demand's route changes.
- Maritime lanes (Red Sea, Gulf, Arabian Sea, Indian Ocean) use the same model plus monsoon month masks.

## Tested (tests/trade.test.ts, 11 tests)
Instability shift, closure shift, congestion split, seasonal sea lane, determinism, save/load, v1->v2 migration, and on the real candidate graph: Hexi closure reroutes Chang'an->Constantinople, Tarim north/south branch switch, Indian Ocean crossing in/out of monsoon window.

## Caveats
- Nodes, edges, costs, capacities and season masks are modelling estimates. Confidence is consensus/approximate/disputed/conjectural; none are "documented" until checked against sources.
- Node coordinates are modern. Demands are placeholders; market, tax and diplomacy consequences come in M5.
