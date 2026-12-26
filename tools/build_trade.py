"""Compile trade candidate network (data/src/trade_*.psv) -> data/trade/graph.json + corridors.json (for province building).
Usage: python3 -I tools/build_trade.py"""
import json, math, os, sys
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.join(HERE, "..")
CONF = {"consensus", "approximate", "disputed", "conjectural"}
def rows(name, n):
    out = []
    for i, line in enumerate(open(os.path.join(ROOT, "data/src", name), encoding="utf8"), 1):
        line = line.rstrip("\n")
        if not line.strip() or line.startswith("#"): continue
        f = line.split("|")
        if len(f) != n: sys.exit(f"{name}:{i}: expected {n} fields, got {len(f)}: {line[:60]}")
        out.append(f)
    return out
def hav(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[1], a[0], b[1], b[0]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(h))
def months(s):
    if s == "-": return 0xFFF
    m = 0
    for t in s.split(","): m |= 1 << (int(t) - 1)
    return m
defs = {p["key"]: p["id"] for p in json.load(open(os.path.join(ROOT, "data/provinces/definitions.json")))["provinces"]}
err, nodes, ids = [], [], {}
for nid, name, prov, kind, lon, lat, conf, note in rows("trade_nodes.psv", 8):
    if prov not in defs: err.append(f"node {nid}: unknown province {prov}")
    if kind not in ("market", "port", "pass"): err.append(f"node {nid}: bad kind")
    if conf not in CONF: err.append(f"node {nid}: bad confidence")
    if nid in ids: err.append(f"duplicate node {nid}")
    ids[nid] = len(nodes)
    nodes.append({"id": nid, "name": name, "province": defs.get(prov, 0), "province_key": prov, "kind": kind, "lon": float(lon), "lat": float(lat), "confidence": conf, "note": note})
edges = []
for a, b, kind, fam, diff, cap, sab, sba, conf, note in rows("trade_edges.psv", 10):
    for x in (a, b):
        if x not in ids: err.append(f"edge {a}-{b}: unknown node {x}")
    if kind not in ("land", "river", "sea"): err.append(f"edge {a}-{b}: bad kind")
    if conf not in CONF: err.append(f"edge {a}-{b}: bad confidence")
    if err and (a not in ids or b not in ids): continue
    dist = hav((nodes[ids[a]]["lon"], nodes[ids[a]]["lat"]), (nodes[ids[b]]["lon"], nodes[ids[b]]["lat"]))
    edges.append({"a": ids[a], "b": ids[b], "kind": kind, "family": fam, "distance_km": round(dist), "difficulty": float(diff),
                  "cost": round(dist * float(diff), 1), "capacity": float(cap), "season_ab": months(sab), "season_ba": months(sba),
                  "confidence": conf, "note": note})
seen = set()
for e in edges:
    k = (min(e["a"], e["b"]), max(e["a"], e["b"]))
    if k in seen: err.append(f"duplicate edge {nodes[e['a']]['id']}-{nodes[e['b']]['id']}")
    seen.add(k)
# connectivity
adj = {i: set() for i in range(len(nodes))}
for e in edges: adj[e["a"]].add(e["b"]); adj[e["b"]].add(e["a"])
comp, stack = set(), [0]
while stack:
    n = stack.pop()
    if n in comp: continue
    comp.add(n); stack += list(adj[n])
if len(comp) != len(nodes): err.append("graph not connected; unreachable: " + ", ".join(nodes[i]["id"] for i in range(len(nodes)) if i not in comp))
if err: print("\n".join(err)); sys.exit(1)
os.makedirs(os.path.join(ROOT, "data/trade"), exist_ok=True)
json.dump({"format": "three-empires-trade-graph", "version": 1, "scenario_note": "Candidate network: which routes carry trade is decided by the simulation, not by this file.",
           "nodes": nodes, "edges": edges}, open(os.path.join(ROOT, "data/trade/graph.json"), "w"), ensure_ascii=False, separators=(",", ":"))
corr = [{"family": e["family"], "pts": [[nodes[e["a"]]["lon"], nodes[e["a"]]["lat"]], [nodes[e["b"]]["lon"], nodes[e["b"]]["lat"]]]} for e in edges if e["kind"] != "sea"]
json.dump({"corridors": corr}, open(os.path.join(ROOT, "data/trade/corridors.json"), "w"))
fam = {}
for e in edges: fam[e["family"]] = fam.get(e["family"], 0) + 1
print(f"OK: {len(nodes)} nodes, {len(edges)} edges ({sum(e['kind']=='sea' for e in edges)} sea), {len(fam)} route families, {sum(1 for n in nodes if n['province'])} nodes linked to provinces")
