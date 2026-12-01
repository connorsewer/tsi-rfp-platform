import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements, workflow_events } from "@/lib/domain/schema";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import { pickedThemes } from "@/lib/outcomes/lessons";
import { trackRecord } from "@/lib/outcomes/outcomes";
import { clip } from "@/lib/text/clip";
import { rowNamer } from "@/lib/extract/row-name";

/**
 * Win themes drafted into the plan: two to four lines the response should keep
 * coming back to, for this buyer. They ride on the plan's own call (AI-TASK-008), so they cost
 * no extra call, and they are drafted only from what TSI has on file: the notes of similar past
 * bids (outcome reason, debrief) and the scoring weights extraction read from this RFP. With
 * neither, nothing is drafted and the plan says so. They land as the suggested answer to the
 * kick-off question on key themes, where a person edits or clears them before saving.
 */

export const WIN_THEMES_MAX = 4;
/** Past bids and weighted questions sent with the plan call. Enough to see a pattern, short enough to stay cheap. */
const WIN_THEME_BIDS_MAX = 6;
const WIN_THEME_WEIGHTS_MAX = 8;
/** The kick-off question the themes answer: "What key themes should our response include?" */
export const WIN_THEMES_QUESTION = 8;

/** Words that say a requirement describes how the response is scored. Same reading as the kick-off prefill. */
export const EVALUATION = /evaluation criteria|evaluated (on|against|based)|scoring (criteria|matrix)|points? (will be )?award/i;

export interface WinTheme {
  theme: string;
  /** What in the inputs it rests on, in a few words: "the 2023 SGI debrief", "technical approach, 40 points". */
  drawn_from: string;
}

export interface WinThemeInputs {
  /** TSI's own notes on similar past bids, closest first. Trusted: the app's records. */
  bids: Array<{ rfp_name: string; issuer_name: string; outcome: string; year: string | null; same_buyer: boolean; notes: string }>;
  /** This RFP's weighted questions, heaviest first. The text is the buyer's, so it is fenced. */
  weights: Array<{ label: string; weight: number; text: string }>;
  /** With no weights, the requirements that describe the scoring. Fenced. */
  criteria: string[];
}


/** What the plan call reads to draft themes. Empty lists mean there is nothing to draft from. */
export function winThemeInputs(db: Db, rfp_id: string): WinThemeInputs {
  const bids = trackRecord(db, rfp_id, Infinity)
    .lines.map((l) => {
      const notes = [
        pickedThemes(l.reason).note || l.reason,
        l.what_worked && `What worked: ${l.what_worked}`,
        l.what_to_change && `What to change: ${l.what_to_change}`,
        l.awarded_to && `Awarded to ${l.awarded_to}`,
        l.award && `Award: ${l.award}`,
      ]
        .filter(Boolean)
        .join(" ");
      return { rfp_name: l.rfp_name, issuer_name: l.issuer_name, outcome: l.final_outcome, year: l.at?.slice(0, 4) ?? null, same_buyer: l.same_issuer, notes: clip(notes.trim(), 500) };
    })
    .filter((b) => b.notes)
    .slice(0, WIN_THEME_BIDS_MAX);

  const rows = db
    .select({ id: requirements.requirement_id, text: requirements.requirement_text, weight: requirements.evaluation_weight, ordinal: requirements.ordinal })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all();
  const named = rowNamer(db, rfp_id);
  const weights = rows
    .filter((r): r is typeof r & { weight: number } => typeof r.weight === "number" && r.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.ordinal - b.ordinal)
    .slice(0, WIN_THEME_WEIGHTS_MAX)
    .map((r) => ({ label: named(r.id), weight: r.weight, text: clip(r.text.replace(/\s+/g, " ").trim(), 200) }));
  const criteria = weights.length
    ? []
    : rows
        .filter((r) => EVALUATION.test(r.text))
        .slice(0, 3)
        .map((r) => clip(r.text.replace(/\s+/g, " ").trim(), 400));
  return { bids, weights, criteria };
}

const hasWinThemeInputs = (i: WinThemeInputs) => i.bids.length + i.weights.length + i.criteria.length > 0;

/** The weights and criteria as fenced text for the plan call. */
export function scoringText(i: WinThemeInputs): UntrustedText[] {
  const text = i.weights.length ? i.weights.map((w) => `${w.label} (weight ${w.weight}): ${w.text}`).join("\n") : i.criteria.join("\n\n");
  return text ? [{ source_object_type: "requirement", source_object_id: "scoring", text }] : [];
}

/** The past bids as the trusted half reads them. */
export function pastBidNotes(i: WinThemeInputs): string[] {
  return i.bids.map((b) => `${b.rfp_name} (${b.issuer_name}${b.same_buyer ? ", this buyer" : ""}${b.year ? `, ${b.year}` : ""}): ${b.outcome}. ${b.notes}`);
}

/**
 * What the app keeps of the model's themes: at most four, each one line, and none at all when
 * there was nothing to draft from, whatever came back.
 */
export function keepWinThemes(raw: ReadonlyArray<Partial<WinTheme>> | null | undefined, inputs: WinThemeInputs): WinTheme[] {
  if (!hasWinThemeInputs(inputs)) return [];
  const seen = new Set<string>();
  const out: WinTheme[] = [];
  for (const t of raw ?? []) {
    const theme = clip((t.theme ?? "").replace(/\s+/g, " ").trim(), 160);
    const key = theme.toLowerCase();
    if (!theme || seen.has(key)) continue;
    seen.add(key);
    out.push({ theme, drawn_from: clip((t.drawn_from ?? "").replace(/\s+/g, " ").trim(), 120) });
    if (out.length === WIN_THEMES_MAX) break;
  }
  return out;
}

export interface PlanWinThemes {
  themes: WinTheme[];
  /** How many past bids and scoring lines they were drafted from. */
  bids: number;
  scoring: number;
}

/** The themes the latest plan drafted, or null for a plan drafted before themes were. */
export function latestWinThemes(db: Db, rfp_id: string): PlanWinThemes | null {
  const ev = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "project_plan.generated")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const m = ev?.metadata as { win_themes?: WinTheme[]; win_theme_basis?: { bids?: number; scoring?: number } } | undefined;
  if (!m || !Array.isArray(m.win_themes)) return null;
  return { themes: m.win_themes, bids: m.win_theme_basis?.bids ?? 0, scoring: m.win_theme_basis?.scoring ?? 0 };
}

/** The kick-off answer the themes suggest, as a list a person edits. */
export function winThemesAnswer(themes: WinTheme[]): string {
  return themes.map((t) => `- ${t.theme}${t.drawn_from ? ` (${t.drawn_from})` : ""}`).join("\n");
}
