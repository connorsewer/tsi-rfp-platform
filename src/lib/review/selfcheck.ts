/**
 * Self-check: `npx tsx src/lib/review/selfcheck.ts`
 *
 * Walks the Saskatchewan RFP's existing drafts through every state path this
 * module owns: triage order, edit, approve, the refusal on a blocked claim and
 * the recorded override, then one SME question — drafted, dispatch approved,
 * left to go overdue, and answered.
 *
 * One model call (AI-TASK-011), and only if a draft is there to ask about. If
 * the provider refuses, the SME section prints why and the rest still runs.
 *
 * Env: DATABASE_PATH overrides the sqlite file; RFP_ID overrides the RFP.
 */
import { eq, like } from "drizzle-orm";

try {
  process.loadEnvFile(".env");
} catch {
  // No .env: the SME section will say what is missing and stop there.
}

import { openDb, type Db } from "@/lib/domain/db";
import { response_items, rfp_opportunities, sme_questions, type GovernanceFlag } from "@/lib/domain/schema";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { approveResponse, editResponse } from "./states";
import { triageQueue } from "./triage";
import { openQuestionsFor } from "@/lib/draft/draft";
import { approveDispatch, draftSmeQuestion, markOverdue, recordAnswer, routeToOwner } from "./sme";
import { reviewerPacket, reviewersWithPackets } from "./packets";

const rule = (title: string) => console.log(`\n${"=".repeat(78)}\n${title}`);
const say = (ok: boolean, text: string) => console.log(`  ${ok ? "ok    " : "refused"} ${text}`);

/**
 * The demo drafts carry no blocked flag, because governance writes those and it
 * scored these two clean. The refusal path still has to be shown, so this adds
 * a D3 certification claim of the shape governance emits and puts the row back
 * the way it found it afterwards.
 */
function withBlockedFlag(db: Db, response_item_id: string, run: () => void) {
  const before = db.select().from(response_items).where(eq(response_items.response_item_id, response_item_id)).get()!;
  const blocked: GovernanceFlag = {
    kind: "d3_certification",
    verdict: "blocked",
    claim_text: "TSI is HITRUST CSF certified.",
    detail: "D3 overlay: a certification TSI does not hold may never appear as asserted.",
  };
  db.update(response_items)
    .set({ governance_flags: [...before.governance_flags, blocked] })
    .where(eq(response_items.response_item_id, response_item_id))
    .run();
  try {
    run();
  } finally {
    db.update(response_items).set({ governance_flags: before.governance_flags }).where(eq(response_items.response_item_id, response_item_id)).run();
    console.log("  (the seeded blocked flag was removed; governance owns this column)");
  }
}

async function main() {
  const db = openDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const rfp = process.env.RFP_ID
    ? db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, process.env.RFP_ID)).get()
    : db.select().from(rfp_opportunities).where(like(rfp_opportunities.rfp_name, "Saskatchewan%")).get();
  if (!rfp) throw new Error("No Saskatchewan RFP in this database. Run the ingest and draft self-checks first.");
  console.log(`RFP ${rfp.rfp_name}\n  ${rfp.rfp_id} · ${rfp.line_of_business} · ${rfp.lifecycle_state}`);

  rule("Triage order");
  const queue = triageQueue(db, rfp.rfp_id);
  if (queue.length === 0) throw new Error("No drafts on this RFP. Run the draft self-check first.");
  queue.forEach((row, i) => {
    const counts = (["blocked", "red", "amber", "green"] as const).filter((v) => row.counts[v] > 0).map((v) => `${row.counts[v]} ${v}`);
    console.log(
      `  ${i + 1}. ${row.requirement.source_label ?? `#${row.requirement.ordinal + 1}`} v${row.response_item.version} ${row.response_item.status}` +
        ` · risk ${row.risk_score ?? `not scored (flags say ${row.derived_risk}/5)`}` +
        ` · flags ${counts.join(", ") || "none"}` +
        ` · overall ${row.confidence_overall?.toFixed(2) ?? "—"}` +
        ` · ${row.required_reviews.length} required review(s)`,
    );
    console.log(`       ${row.requirement.requirement_text.replace(/\s+/g, " ").slice(0, 110)}`);
  });

  rule("Edit in place");
  const target = queue[0].response_item;
  const edited = editResponse(db, {
    response_item_id: target.response_item_id,
    response_text: `${target.response_text}\n\nReviewer note: confirmed with the control owner before approval.`,
    actor_id: DEMO_ACTOR_ID,
  });
  say(
    edited.ok,
    edited.ok
      ? `v${target.version} -> v${edited.response_item.version}, status still ${edited.response_item.status}, change_history ${edited.response_item.change_history.length} entries`
      : edited.error,
  );

  rule("Approve a clean answer");
  const clean = edited.ok ? edited.response_item : target;
  const approved = approveResponse(db, { response_item_id: clean.response_item_id, actor_id: DEMO_ACTOR_ID, note: "Sources check out." });
  say(approved.ok, approved.ok ? `v${approved.response_item.version} approved by ${approved.response_item.owner_approved_by}; requirement marked reviewed` : approved.error);

  rule("Approve over a blocked claim");
  const second = queue[1]?.response_item ?? queue[0].response_item;
  withBlockedFlag(db, second.response_item_id, () => {
    const refused = approveResponse(db, { response_item_id: second.response_item_id, actor_id: DEMO_ACTOR_ID });
    say(refused.ok, refused.ok ? "approved (this should not happen)" : refused.error);
    const override = approveResponse(db, {
      response_item_id: second.response_item_id,
      actor_id: DEMO_ACTOR_ID,
      override_reason: "Budish (Compliance) cleared the 'aligned with ISO 27001' wording on 2026-09-19; the certified claim was struck.",
    });
    say(override.ok, override.ok ? `approved with the override recorded on the event, action ${override.response_item.change_history.at(-1)?.action}` : override.error);
  });

  rule("SME question (one model call)");
  const asking = second;
  const open = openQuestionsFor(db, asking.ai_run_id);
  const question = open[0] ?? "Confirm that multi-factor authentication covers every account type in scope, including service accounts.";
  const recipient = routeToOwner(db, "information_security");
  console.log(`  Routes to ${recipient.name}${recipient.department ? `, ${recipient.department}` : ""} (${recipient.routing})`);
  console.log(`  Responsibility: ${recipient.responsibility ?? "none on file"}`);
  console.log(`  Asking: ${question.replace(/\s+/g, " ").slice(0, 140)}`);

  const { gateway } = await import("@/lib/ai-gateway");
  let drafted;
  try {
    drafted = await draftSmeQuestion(db, gateway, {
      response_item_id: asking.response_item_id,
      domain: "information_security",
      open_question: question,
      correlation_id: `review-selfcheck-${Date.now()}`,
    });
  } catch (err) {
    console.log(`  skipped — the provider failed: ${(err as Error).message}`);
    console.log("  Nothing was written. The rest of this self-check does not need a model.");
    return summary(db, rfp.rfp_id);
  }
  if (!drafted.ok) {
    console.log(`  skipped — ${drafted.error}`);
    return summary(db, rfp.rfp_id);
  }

  console.log(`\n  Subject: ${drafted.question.subject}`);
  console.log(`  ${drafted.question.body.replace(/\n/g, "\n  ")}`);
  console.log(`\n  status ${drafted.question.status} · due ${drafted.question.due_at}`);

  const dispatched = approveDispatch(db, { sme_question_id: drafted.question.sme_question_id, approved_by: DEMO_ACTOR_ID });
  say(dispatched.ok, dispatched.ok ? `status ${dispatched.question.status}, approved by ${dispatched.question.dispatch_approved_by}. Nothing was sent.` : dispatched.error);

  // Silence is never approval: push the clock past the due date and let it lapse
  // before the answer arrives, so the overdue row is still open to answer.
  db.update(sme_questions)
    .set({ due_at: new Date(Date.now() - 86_400_000).toISOString() })
    .where(eq(sme_questions.sme_question_id, drafted.question.sme_question_id))
    .run();
  const overdue = markOverdue(db);
  console.log(`  markOverdue: ${overdue.length} question(s) -> overdue, still open (answered_at ${overdue[0]?.answered_at ?? "null"})`);

  const answered = recordAnswer(db, {
    sme_question_id: drafted.question.sme_question_id,
    answer_text: "Confirmed: MFA is enforced for all remote and privileged access. Service accounts are excluded and controlled by vaulted credentials with quarterly review.",
    actor_id: DEMO_ACTOR_ID,
  });
  say(answered.ok, answered.ok ? `status ${answered.question.status}, answered at ${answered.question.answered_at}` : answered.error);

  summary(db, rfp.rfp_id);
}

function summary(db: Db, rfp_id: string) {
  rule("Reviewer packets (BR-016: only the assigned items)");
  const reviewers = reviewersWithPackets(db, rfp_id).slice(0, 5);
  if (reviewers.length === 0) console.log("  No draft names a domain that anyone owns.");
  for (const reviewer of reviewers) {
    const packet = reviewerPacket(db, rfp_id, reviewer.person_id)!;
    console.log(
      `  ${packet.name}${packet.department ? `, ${packet.department}` : ""} — ${packet.items.length} item(s) in ${[...new Set(packet.items.flatMap((i) => i.matched_domains))].join(", ")}, due ${packet.due_at}`,
    );
    for (const entry of packet.items)
      console.log(`      ${entry.requirement.source_label ?? entry.requirement.requirement_id.slice(0, 8)}: ${entry.requested_action[0]?.slice(0, 110)}`);
  }

  rule("Queue after the run");
  for (const row of triageQueue(db, rfp_id)) {
    console.log(
      `  ${row.requirement.source_label ?? `#${row.requirement.ordinal + 1}`} v${row.response_item.version} ${row.response_item.status} · SME ${row.sme_statuses.join(", ") || "none"}`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
