import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { extracted_fields, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import type { KickoffDrafts } from "@/lib/ai-gateway/tasks/kickoff-and-project-plan-generator";
import { fieldLabel } from "@/lib/today/fields";

/**
 * D-117 (AI gaps item 8). Most kick-off questions started blank although the RFP answers them:
 * the problem, the pain points, what the buyer asks for and the buyer's own words. Extraction now
 * reads what the buyer says about the bid (CONTEXT_FIELD_NAMES), the plan call drafts those four
 * answers from it at no extra call, and the kick-off form offers them like its other suggestions.
 * Nothing is recorded until a person saves it; once saved, the drafter reads it (D-114).
 */

/** The buyer's text the drafts rest on, in the order the plan reads it. */
const BUYER_FIELDS = ["background", "objectives", "service_volumes", "service_scope"] as const;

/** The buyer's own words for a field, the person's value first. */
function buyerWords(db: Db, rfp_id: string, names: readonly string[]): Map<string, string> {
  const rows = db
    .select()
    .from(extracted_fields)
    .where(and(eq(extracted_fields.rfp_id, rfp_id), inArray(extracted_fields.field_name, [...names])))
    .orderBy(desc(extracted_fields.created_at))
    .all();
  const out = new Map<string, string>();
  for (const name of names) {
    const mine = rows.filter((r) => r.field_name === name);
    const row = mine.find((r) => r.status === "human_confirmed") ?? mine.find((r) => r.status === "found");
    const text = (row?.human_value ?? row?.extracted_value ?? row?.normalized_value)?.trim();
    if (text) out.set(name, text);
  }
  return out;
}

/** What the buyer wrote about the bid, fenced for the plan call. Empty when extraction found none of it. */
export function buyerContext(db: Db, rfp_id: string): UntrustedText[] {
  const words = buyerWords(db, rfp_id, BUYER_FIELDS);
  if (!words.has("service_scope")) {
    const scope = db.select({ s: rfp_opportunities.service_scope }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.s ?? [];
    if (scope.length) words.set("service_scope", scope.join(", ").replace(/_/g, " "));
  }
  return BUYER_FIELDS.flatMap((name) => {
    const text = words.get(name);
    return text ? [{ source_object_type: "extracted_field", source_object_id: name, text: `${fieldLabel(name)}: ${text}` }] : [];
  });
}

const squash = (s: string) => s.replace(/[\s ]+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
export const VERBIAGE_MAX = 6;

/**
 * What the app keeps of the model's drafts: nothing without buyer text to rest on, each answer
 * clipped, and only the phrases that appear word for word in what the buyer wrote.
 */
export function keepKickoffDrafts(raw: Partial<KickoffDrafts> | null | undefined, context: readonly UntrustedText[]): KickoffDrafts | null {
  if (!raw || !context.length) return null;
  const haystack = squash(context.map((c) => c.text).join("\n")).toLowerCase();
  const seen = new Set<string>();
  const verbiage: string[] = [];
  for (const p of raw.verbiage ?? []) {
    const phrase = squash(p ?? "").replace(/^["“”']+|["“”'.,;:]+$/g, "");
    const key = phrase.toLowerCase();
    if (phrase.length < 3 || phrase.length > 120 || seen.has(key) || !haystack.includes(key)) continue;
    seen.add(key);
    verbiage.push(phrase);
    if (verbiage.length === VERBIAGE_MAX) break;
  }
  const text = (s: string | undefined, n: number) => clip((s ?? "").replace(/[ \t]+/g, " ").trim(), n);
  const drafts = { problem: text(raw.problem, 500), pain_points: text(raw.pain_points, 800), solution: text(raw.solution, 500), verbiage };
  return drafts.problem || drafts.pain_points || drafts.solution || drafts.verbiage.length ? drafts : null;
}

/** The drafts the latest plan made, or null. */
export function latestKickoffDrafts(db: Db, rfp_id: string): KickoffDrafts | null {
  const m = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "project_plan.generated")))
    .orderBy(desc(workflow_events.sequence))
    .get()?.metadata as { kickoff_drafts?: KickoffDrafts | null } | undefined;
  return m?.kickoff_drafts ?? null;
}

/** The verbiage answer as the form shows it: one quoted phrase per line. */
export const verbiageAnswer = (phrases: readonly string[]) => phrases.map((p) => `- “${p}”`).join("\n");
