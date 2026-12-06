import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import type { KickoffDrafts } from "@/lib/ai-gateway/tasks/kickoff-and-project-plan-generator";
import { fieldLabel } from "@/lib/today/fields";
import { fieldRows, isSettledField, wordsOf } from "@/lib/extract/field-value";
import { clip } from "@/lib/text/clip";

/** D-117. The plan call drafts four kick-off answers from the buyer's text at no extra call. Nothing is recorded until a person saves it. */

const BUYER_FIELDS = ["background", "objectives", "service_volumes", "service_scope"] as const;

/** The person's value first. */
function buyerWords(db: Db, rfp_id: string, names: readonly string[]): Map<string, string> {
  const rows = fieldRows(db, rfp_id, names);
  const out = new Map<string, string>();
  for (const name of names) {
    const row = rows.get(name);
    const text = (row && isSettledField(row.status) ? wordsOf(row) : null)?.trim();
    if (text) out.set(name, text);
  }
  return out;
}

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
const VERBIAGE_MAX = 6;

/** Each answer clipped, and only phrases that appear word for word in what the buyer wrote. */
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

export function latestKickoffDrafts(db: Db, rfp_id: string): KickoffDrafts | null {
  const m = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "project_plan.generated")))
    .orderBy(desc(workflow_events.sequence))
    .get()?.metadata as { kickoff_drafts?: KickoffDrafts | null } | undefined;
  return m?.kickoff_drafts ?? null;
}

export const verbiageAnswer = (phrases: readonly string[]) => phrases.map((p) => `- “${p}”`).join("\n");
