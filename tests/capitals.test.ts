// M3.0a: the proposed capital list is complete, consistent with 610 ownership, honestly labelled, and the validator rejects each kind of damage.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { capitalDataError, type CapitalRecord } from "../src/sim/polity_data";

const J = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const cap = J("data/polity/capitals_610.json"), own = J("data/scenarios/610/ownership.json"), cs = J("data/countries.json");
const ownRec = own.ownership ?? own, countries: { tag: string }[] = Array.isArray(cs) ? cs : cs.countries;
const owners = new Map<string, number[]>(); for (const c of countries) owners.set(c.tag, []);
for (const [id, v] of Object.entries<any>(ownRec)) owners.get(v.owner)!.push(Number(id));
const tags = countries.map((c) => c.tag).filter((t) => t !== "TRB");
const recs = (): CapitalRecord[] => JSON.parse(JSON.stringify(cap.capitals));

test("proposed capital list: 48 states, all valid against 610 ownership, no capital for the stateless commons", () => {
  assert.equal(cap.capitals.length, 48); assert.equal(capitalDataError(recs(), owners, tags), "");
  assert.ok(!cap.capitals.some((r: CapitalRecord) => r.tag === "TRB")); assert.match(cap.status, /APPROVED by owner 2026-12-30/);
});
test("honesty: no record claims a citation it does not have; multi-province choices carry a confidence other than sole_province", () => {
  for (const r of cap.capitals as CapitalRecord[]) { assert.equal(r.basis, "historical_consensus_unreferenced"); assert.equal(r.confidence === "sole_province", owners.get(r.tag)!.length === 1); }
});
test("known anchors: Constantinople, Ctesiphon, Toledo, Pavia", () => {
  const by = (t: string) => cap.capitals.find((r: CapitalRecord) => r.tag === t);
  assert.match(by("BYZ").seat, /Constantinople/); assert.match(by("SAS").seat, /Ctesiphon/); assert.match(by("VIS").seat, /Toledo/); assert.match(by("LOM").seat, /Pavia/);
});
test("validator rejects each kind of damage", () => {
  const bad = (f: (r: CapitalRecord[]) => void, re: RegExp) => { const r = recs(); f(r); assert.match(capitalDataError(r, owners, tags), re); };
  bad((r) => r.pop(), /no capital record/); bad((r) => r.push({ ...r[0]! }), /duplicate/); bad((r) => (r[0]!.tag = "ZZZ"), /unknown tag/);
  bad((r) => (r[0]!.capital_province = 150), /not owned/); bad((r) => (r[0]!.capital_province = 1.5), /integer/); bad((r) => (r[0]!.confidence = "certain"), /bad confidence/);
  bad((r) => { const x = r.find((q) => q.tag === "BYZ")!; x.confidence = "sole_province"; }, /sole_province but owns/); bad((r) => { const x = r.find((q) => q.tag === "NEU")!; x.confidence = "consensus"; }, /must be sole_province/);
  bad((r) => (r[0]!.rationale = ""), /rationale/); bad((r) => (r[0]!.basis = ""), /basis/);
  bad((r) => { const x = r.find((q) => q.tag === "SUI")!; x.alternative_province = x.capital_province; }, /alternative_province/);
});
