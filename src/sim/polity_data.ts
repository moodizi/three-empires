/** M3.0a: strict validation of the sourced capital list. Pure TS. A capital must be a province the state owns at the scenario start. */
export interface CapitalRecord { tag: string; capital_province: number; seat: string; confidence: string; rationale: string; basis: string; alternative_province?: number }
export const CAPITAL_CONFIDENCE = ["consensus", "approximate", "disputed", "sole_province"] as const;

/** Returns "" when valid, else a message. `owners` maps tag -> province ids owned at start; `tags` is the list of states that need a capital (everything except the stateless commons). */
export function capitalDataError(records: CapitalRecord[], owners: Map<string, number[]>, tags: string[]): string {
  const seen = new Set<string>();
  for (const r of records) {
    if (typeof r.tag !== "string" || !owners.has(r.tag)) return `capital record for unknown tag ${JSON.stringify(r.tag)}`;
    if (seen.has(r.tag)) return `duplicate capital record for ${r.tag}`; seen.add(r.tag);
    if (!Number.isInteger(r.capital_province)) return `${r.tag}: capital_province must be an integer`;
    const own = owners.get(r.tag)!;
    if (!own.includes(r.capital_province)) return `${r.tag}: capital province ${r.capital_province} is not owned by it at the start`;
    if (!(CAPITAL_CONFIDENCE as readonly string[]).includes(r.confidence)) return `${r.tag}: bad confidence ${JSON.stringify(r.confidence)}`;
    if (r.confidence === "sole_province" && own.length !== 1) return `${r.tag}: marked sole_province but owns ${own.length} provinces`;
    if (own.length === 1 && r.confidence !== "sole_province") return `${r.tag}: owns one province so confidence must be sole_province`;
    if (typeof r.rationale !== "string" || r.rationale.length < 10) return `${r.tag}: rationale missing`;
    if (typeof r.basis !== "string" || !r.basis) return `${r.tag}: basis missing`;
    if (r.alternative_province !== undefined && (!own.includes(r.alternative_province) || r.alternative_province === r.capital_province)) return `${r.tag}: alternative_province must be another province of the same state`;
  }
  for (const t of tags) if (!seen.has(t)) return `no capital record for ${t}`;
  return "";
}
