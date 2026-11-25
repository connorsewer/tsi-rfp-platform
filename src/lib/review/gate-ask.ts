import { and, eq, inArray, isNull } from "drizzle-orm";
import { settleRfp } from "./gate-verdicts";
import type { Db } from "@/lib/domain/db";
import { domain_owners, people, requirement_gates, requirements, sme_questions } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { expertQuestionText } from "@/lib/governance/expert-text";
import { rfpLob } from "@/lib/people/directory";
import { questionExperts } from "@/lib/write/experts";
import { labelFixer } from "@/lib/rfp/source-label";
import { makeExpertRequest, type DeskRow } from "./expert-desk";
import { approveDispatch, QUESTION_BODY_MAX, QUESTION_SUBJECT_MAX } from "./sme";
import { dueRefusal } from "./due-choice";
import { rowsAsWords } from "@/lib/text/rich";
import { headingPathLine, headingPaths, inDocumentOrder } from "@/lib/extract/outline";

/**
 * D-235. Open gates to an expert, from Triage (Nikki, 10-15 call). Each gate becomes an
 * expert question on the named person's one link (D-212, D-273): "can TSI meet this as written?". The
 * question's words are the app's, never a model's, so a gate goes out exactly as the RFP put it. The
 * person who presses approves sending, as on Review. The expert's answer comes back on the question
 * and shows on the gate; deciding the gate stays a person's act on its own form.
 *
 * D-302: the press always names the person; the dialog pre-picks the suggested expert and nothing falls
 * back to the row's Writer. A gate already decided, and one already out to the same person and still
 * open, are left out, with the reason, so pressing twice sends nothing twice.
 */

export interface GateAskSent {
  person_id: string;
  name: string;
  /** Gate labels put on this person's link. */
  labels: string[];
  /** The link, once, when this press made it; null when the gates went on a link they already have. */
  path: string | null;
  desk: DeskRow;
  /** When the person's link stops working, unless more is routed to them first. */
  expires_at: string;
  replaced: boolean;
  review_ids: string[];
  /** The first question's words, for an email. */
  topic: string;
  body: string;
  due_at: string | null;
}

export interface GateAskSkipped {
  label: string;
  why: "decided" | "already_asked" | "not_a_gate" | "not_suggested";
}

export type GateAskResult = { ok: true; sent: GateAskSent[]; skipped: GateAskSkipped[] } | { ok: false; message: string };

/** The subject area a person answers for on this RFP's line of business, or the row's category when they answer for none. */
function domainFor(db: Db, person_id: string, lob: string | null, fallback: string): string {
  const rows = db
    .select({ domain: domain_owners.domain, lob: domain_owners.line_of_business })
    .from(domain_owners)
    .where(and(eq(domain_owners.person_id, person_id), isNull(domain_owners.effective_to)))
    .all();
  return rows.filter((r) => r.lob === null || r.lob === lob).map((r) => r.domain).sort()[0] ?? fallback;
}

/**
 * The question an expert reads for one gate. D-578: `under` is the headings the row sits under
 * (`headingPathLine`), first in the body, so the expert sees where in the RFP the words are.
 * The subject stays the label and the question.
 */
export function gateQuestion(label: string, text: string, under?: string | null): { subject: string; body: string } {
  // D-578: the Under line and the question always fit; a long gate gives up the end of the RFP's words instead.
  const head = `${under ? `Under: ${under}\n\n` : ""}The RFP says:\n\n`;
  const ask = "\n\nCan TSI meet this as written? If not, what would it take? Say what we would need to attach to show it, if anything.";
  const words = expertQuestionText(text);
  const room = Math.max(0, QUESTION_BODY_MAX - head.length - ask.length);
  const fits = words.length <= room ? words : `${words.slice(0, Math.max(0, room - 1)).trimEnd()}…`;
  return {
    subject: `${label} Can TSI meet this?`.slice(0, QUESTION_SUBJECT_MAX),
    body: `${head}${fits}${ask}`.slice(0, QUESTION_BODY_MAX),
  };
}

const OPEN = ["pending_dispatch_approval", "approved_for_dispatch", "awaiting_response"] as const;

type Planned = { requirement: typeof requirements.$inferSelect; gate: typeof requirement_gates.$inferSelect; person: typeof people.$inferSelect; label: string };

/** What a press would send and leave out, read without writing: the card says it before anything goes. */
export function planGateAsk(
  db: Db,
  /** `suggested_only`: Ask and agents send a gate only to its expert (the one chosen, else suggested), never to someone the person did not see there (D-302, D-537). */
  input: { rfp_id: string; requirement_ids: string[]; sme_person_id?: string | null; suggested_only?: boolean },
): { ok: true; items: Planned[]; skipped: GateAskSkipped[] } | { ok: false; message: string } {
  const ids = [...new Set(input.requirement_ids.filter(Boolean))];
  if (!ids.length) return { ok: false, message: "Choose at least one gate." };
  // D-302: a person always names who is asked. The row's Writer is never the fallback.
  if (!input.sme_person_id) return { ok: false, message: "Choose who to ask." };
  const to = db.select().from(people).where(eq(people.person_id, input.sme_person_id)).get();
  if (!to) return { ok: false, message: "That person is not on People." };
  const rows = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, input.rfp_id), inArray(requirements.requirement_id, ids)))
    .all()
    .sort((a, b) => a.ordinal - b.ordinal);
  if (!rows.length) return { ok: false, message: "Those requirements are not on this RFP. Reload and try again." };
  const gates = new Map(
    db
      .select()
      .from(requirement_gates)
      .where(inArray(requirement_gates.requirement_id, rows.map((r) => r.requirement_id)))
      .all()
      .map((g) => [g.requirement_id, g]),
  );
  const fix = labelFixer(db, input.rfp_id);
  // D-537: the row's expert, the one a person chose before Signet's suggestion.
  const expertOf = questionExperts(db, input.rfp_id);
  const items: Planned[] = [];
  const skipped: GateAskSkipped[] = [];
  for (const r of rows) {
    const label = fix(r.source_label) ?? `#${r.ordinal + 1}`;
    const g = gates.get(r.requirement_id);
    if (!g || g.final_disposition === "not_a_gate") {
      skipped.push({ label, why: "not_a_gate" });
      continue;
    }
    if (g.final_disposition !== "unresolved" || g.decided_by) {
      skipped.push({ label, why: "decided" });
      continue;
    }
    const person = to;
    const expert = expertOf(r);
    if (input.suggested_only && (expert?.kind !== "person" || expert.id !== person.person_id)) {
      skipped.push({ label, why: "not_suggested" });
      continue;
    }
    const out = db
      .select({ id: sme_questions.sme_question_id })
      .from(sme_questions)
      .where(and(eq(sme_questions.requirement_id, r.requirement_id), eq(sme_questions.sme_person_id, person.person_id), inArray(sme_questions.status, [...OPEN])))
      .get();
    if (out) {
      skipped.push({ label, why: "already_asked" });
      continue;
    }
    items.push({ requirement: r, gate: g, person, label });
  }
  return { ok: true, items, skipped };
}

export function askOnGates(db: Db, input: { rfp_id: string; requirement_ids: string[]; actor_id: string; sme_person_id?: string | null; suggested_only?: boolean; due?: string | null; now?: Date }): GateAskResult {
  if (!input.actor_id) return { ok: false, message: "Sending gates to experts needs a named person." };
  const refused = input.due ? dueRefusal(input.due) : null;
  if (refused) return { ok: false, message: refused };
  const plan = planGateAsk(db, input);
  if (!plan.ok) return plan;
  const lob = rfpLob(db, input.rfp_id);
  const byPerson = new Map<string, GateAskSent>();
  const paths = headingPaths(inDocumentOrder(db, input.rfp_id));
  try {
    db.transaction(() => {
      for (const { requirement: r, gate: g, person, label } of plan.items) {
        const words = gateQuestion(label, rowsAsWords(r.requirement_text), headingPathLine(paths.get(r.requirement_id) ?? [], r.requirement_id));
        // D-578: the row's subject area, as the expert suggestion reads it, never the gate's own category.
        const domain = domainFor(db, person.person_id, lob, r.category);
        const drafted = db
          .insert(sme_questions)
          .values({ rfp_id: input.rfp_id, requirement_id: r.requirement_id, response_item_id: null, domain, sme_person_id: person.person_id, subject: words.subject, body: words.body, status: "pending_dispatch_approval" })
          .returning()
          .get();
        recordEvent(db, {
          correlation_id: `sme-${drafted.sme_question_id}`,
          rfp_id: input.rfp_id,
          event_type: "sme_question.drafted",
          actor_type: "user",
          actor_id: input.actor_id,
          previous_state: "draft",
          new_state: "pending_dispatch_approval",
          related_object_type: "sme_question",
          related_object_id: drafted.sme_question_id,
          metadata: { domain, routing: "picked", recipient_name: person.name, requirement_id: r.requirement_id, gate_id: g.gate_id, from: "gate" },
        });
        const approved = approveDispatch(db, { sme_question_id: drafted.sme_question_id, approved_by: input.actor_id, due: input.due });
        if (!approved.ok) throw new Error(approved.error);
        const link = makeExpertRequest(db, {
          target_type: "sme_question",
          target_id: drafted.sme_question_id,
          reviewer_person_id: person.person_id,
          requested_by: input.actor_id,
          requested_action: words.subject,
          due_at: approved.question.due_at,
          now: input.now,
        });
        if (!link.ok) throw new Error(link.message);
        const sent = byPerson.get(person.person_id);
        if (sent) {
          sent.labels.push(label);
          sent.review_ids.push(link.request.review_id);
          // A link made for this person earlier in this press is the one they get.
          sent.path ??= link.path;
          sent.desk = link.desk;
          sent.expires_at = link.expires_at;
        } else
          byPerson.set(person.person_id, {
            person_id: person.person_id,
            name: person.name,
            labels: [label],
            path: link.path,
            desk: link.desk,
            expires_at: link.expires_at,
            replaced: link.replaced,
            review_ids: [link.request.review_id],
            topic: words.subject,
            body: words.body,
            due_at: approved.question.due_at,
          });
      }
    });
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "The gates were not sent. Try again." };
  }
  // D-271: a new expert on a gate the experts passed opens it again until they say.
  settleRfp(db, input.rfp_id, input.actor_id);
  return { ok: true, sent: [...byPerson.values()], skipped: plan.skipped };
}
