import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { content_items, rfp_opportunities } from "@/lib/domain/schema";
import { OUT_OF_CIRCULATION } from "@/lib/draft/library-used";
import type { TrackRecord } from "./outcomes";
import { latestOutcomes } from "./signals";

/**
 * D-033. What the post-mortems say at the next go or no-go, without a model: why the similar
 * bids were lost, grouped into a few plain themes, and which library answers the wins were
 * built from. The other half lives where the rework happens: an answer cited only in losses
 * is picked for review in Write › Library used.
 */

export const LOSS_THEMES = [
  ["price", /\b(pric\w*|cost\w*|fees?|rates?|cheaper|lowest|budget|expensive)\b/i],
  ["incumbent", /\b(incumbent|existing (vendor|provider)|current (vendor|provider)|renewed with)\b/i],
  ["experience", /\b(experience|references?|case stud\w*|similar (work|clients?)|track record)\b/i],
  ["compliance", /\b(disqualif\w*|non-?complian\w*|missed|late|page limit|format|mandatory)\b/i],
  ["approach", /\b(approach|methodolog\w*|technical|solution|staffing|implementation|scope)\b/i],
] as const;
export type LossTheme = (typeof LOSS_THEMES)[number][0] | "other";

/** The text a loss is themed from: its reason and its debrief's "what to change". */
export function lossText(l: Pick<TrackRecord["lines"][number], "reason" | "what_to_change">): string {
  return [l.reason, l.what_to_change].filter(Boolean).join(" ");
}

/**
 * "The 2 losses: price (2)". A loss can carry two themes; one with none counts as other.
 * D-040: Jev's read of a loss, when `jev` has one, replaces the keyword rules for that loss.
 */
export function lossThemes(record: TrackRecord, jev?: Map<string, LossTheme[]>): Array<{ theme: LossTheme; count: number }> {
  const counts = new Map<LossTheme, number>();
  for (const l of record.lines.filter((x) => x.final_outcome === "lost")) {
    const text = lossText(l);
    const hits = jev?.get(text) ?? LOSS_THEMES.filter(([, re]) => re.test(text)).map(([t]) => t as LossTheme);
    for (const t of hits.length ? hits : (["other"] as LossTheme[])) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return [...counts].map(([theme, count]) => ({ theme, count })).sort((a, b) => b.count - a.count || a.theme.localeCompare(b.theme));
}

export interface WinningItem {
  content_item_id: string;
  title: string;
  wins: number;
}

/** Library answers the approved answers of won bids cited, for the same issuer or line of business. */
export function winningMaterial(db: Db, rfp_id: string, limit = 3): WinningItem[] {
  const rfps = db.select().from(rfp_opportunities).all();
  const rfp = rfps.find((r) => r.rfp_id === rfp_id);
  if (!rfp) return [];
  const issuer = rfp.issuer_name.trim().toLowerCase();
  const outcomes = latestOutcomes(db);
  const wins = new Map<string, number>();
  for (const r of rfps) {
    if (r.rfp_id === rfp_id || outcomes.get(r.rfp_id)?.final_outcome !== "won") continue;
    if (r.issuer_name.trim().toLowerCase() !== issuer && r.line_of_business !== rfp.line_of_business) continue;
    const cited = new Set([...latestResponses(db, r.rfp_id, { approvedOnly: true }).values()].flatMap((a) => a.source_content_item_ids));
    for (const id of cited) wins.set(id, (wins.get(id) ?? 0) + 1);
  }
  if (!wins.size) return [];
  return db
    .select({ id: content_items.content_item_id, title: content_items.title, trust: content_items.trust_status })
    .from(content_items)
    .where(inArray(content_items.content_item_id, [...wins.keys()]))
    .all()
    .filter((c) => !OUT_OF_CIRCULATION.includes(c.trust as never))
    .map((c) => ({ content_item_id: c.id, title: c.title, wins: wins.get(c.id)! }))
    .sort((a, b) => b.wins - a.wins || a.title.localeCompare(b.title))
    .slice(0, limit);
}

export { inLossesOnly } from "./signals";
