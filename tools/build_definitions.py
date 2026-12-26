"""Validate and compile data/src/*.psv into engine-neutral JSON. Keeps province ids stable via id_registry.json.
Usage: python3 -I tools/build_definitions.py"""
import json, os, sys
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.join(HERE, "..")
sys.path.insert(0, os.path.join(HERE, "geo"))
import numpy as np, project as P, raster

ALLOCATION = {"EUR": 30, "BYZ": 14, "IND": 17, "LEV": 13, "CAS": 12, "CHN": 17, "KOR": 3, "IRN": 11, "ARB": 9,
              "MAG": 6, "MES": 6, "CAU": 4, "PON": 3, "STE": 2, "TIB": 2, "SEA": 1}   # approved; sums to 150
CONF = {"consensus", "approximate", "disputed", "conjectural"}   # 'documented' is deliberately absent until a source is checked
TERRAIN = {"plain", "hills", "mountain", "desert", "steppe", "forest", "coast", "island", "marsh", "plateau", "river", "oasis"}

def rows(name, n):
    out = []
    for i, line in enumerate(open(os.path.join(ROOT, "data", "src", name), encoding="utf8"), 1):
        line = line.rstrip("\n")
        if not line.strip() or line.startswith("#"): continue
        f = line.split("|")
        if len(f) != n: sys.exit(f"{name}:{i}: expected {n} fields, got {len(f)}")
        out.append(f)
    return out

def main():
    err = []
    countries = []
    for tag, name, kind, color, conf, note in rows("countries.psv", 6):
        if conf not in CONF: err.append(f"country {tag}: bad confidence {conf}")
        countries.append({"tag": tag, "name": name, "kind": kind, "color": color, "confidence": conf, "note": note})
    tags = {c["tag"] for c in countries}
    if len(tags) != len(countries): err.append("duplicate country tags")

    prov = []
    for key, name, region, terr, lon, lat, seat, reach, basis, conf, note in rows("provinces.psv", 11):
        if conf not in CONF: err.append(f"{key}: bad confidence {conf}")
        if terr not in TERRAIN: err.append(f"{key}: bad terrain {terr}")
        if not set(basis) <= set("PGST"): err.append(f"{key}: bad basis {basis}")
        prov.append({"key": key, "name": name, "region": region, "terrain": terr, "seed": [float(lon), float(lat)],
                     "seat": seat, "reach_deg": float(reach), "basis": basis, "confidence": conf, "note": note})
    keys = [p["key"] for p in prov]
    if len(set(keys)) != len(keys): err.append("duplicate province keys")
    counts = {}
    for p in prov: counts[p["region"]] = counts.get(p["region"], 0) + 1
    if counts != ALLOCATION: err.append(f"allocation mismatch: {counts}")
    if sum(counts.values()) != 150: err.append("total != 150")

    own = {}
    for key, owner, conf, note in rows("ownership_610.psv", 4):
        if key not in keys: err.append(f"ownership: unknown province {key}")
        if owner not in tags: err.append(f"ownership {key}: unknown owner {owner}")
        if conf not in CONF: err.append(f"ownership {key}: bad confidence {conf}")
        if key in own: err.append(f"ownership: duplicate {key}")
        own[key] = {"owner": owner, "confidence": conf, "note": note}
    for k in keys:
        if k not in own: err.append(f"ownership missing for {k}")

    land = raster.land_mask()
    for p in prov:
        x, y = P.px(*p["seed"]); x, y = int(x), int(y)
        if not (0 <= x < P.W and 0 <= y < P.H) or not land[y, x]:
            err.append(f"{p['key']}: seed {p['seed']} is not on land")
    if err:
        print("\n".join(err)); sys.exit(1)

    regp = os.path.join(ROOT, "data", "provinces", "id_registry.json")
    reg = json.load(open(regp)) if os.path.exists(regp) else {"next_id": 1, "ids": {}}
    for k in keys:
        if k not in reg["ids"]: reg["ids"][k] = reg["next_id"]; reg["next_id"] += 1
    for p in prov: p["id"] = reg["ids"][p["key"]]
    os.makedirs(os.path.dirname(regp), exist_ok=True)
    json.dump(reg, open(regp, "w"), indent=0)
    src = {"sources": ["NE10"], "note": "Seeds placed at approximate historical seats; coordinates from modern geography."}
    json.dump({"format": "three-empires-provinces", "version": 1, "provinces": prov, **src},
              open(os.path.join(ROOT, "data", "provinces", "definitions.json"), "w"), ensure_ascii=False, indent=0)
    json.dump({"format": "three-empires-countries", "version": 1, "countries": countries},
              open(os.path.join(ROOT, "data", "countries.json"), "w"), ensure_ascii=False, indent=0)
    os.makedirs(os.path.join(ROOT, "data", "scenarios", "610"), exist_ok=True)
    json.dump({"format": "three-empires-ownership", "scenario": "610", "start_year": 610,
               "ownership": {str(reg["ids"][k]): {"key": k, **v} for k, v in own.items()}},
              open(os.path.join(ROOT, "data", "scenarios", "610", "ownership.json"), "w"), ensure_ascii=False, indent=0)
    print(f"OK: {len(prov)} provinces, {len(countries)} polities, ownership complete; region counts match approved allocation")

main()
