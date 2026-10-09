import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mintCard, press } from "@/lib/actions/cards";
import type { ActionDef, ActionPreview } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { assignTaskOwner, setTaskStatus } from "./kickoff";
import { PLAN_ACTIONS } from "./plan-actions";
import { editTask } from "./plan-edits";

// WO-ask step 2: each Plan & assign act's card says what pressing does in the plan's own words,
// refuses when there is nothing to show, and moves on when what it read changed before the press.

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const JOANNA: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "turn-1", turn_id: "turn-1" };
const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "super_admin", via: "ask", correlation_id: "turn-2", turn_id: "turn-2" };

function setup(lifecycle_state: "drafting" | "decision_pending" = "drafting") {
  const db = openDb(":memory:");
  db.insert(S.people).values([{ person_id: "p-neil", name: "Neil Brooks" }, { person_id: "p-joanna", name: "Joanna Neal" }]).run();
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "SGI 26-26", issuer_name: "SGI", lifecycle_state, submission_deadline: "2026-11-20T22:00:00.000Z", submission_timezone: "America/Chicago" })
    .returning()
    .get();
  const task = db
    .insert(S.tasks)
    .values({ rfp_id: rfp.rfp_id, task_type: "drafting", title: "Draft security answers", owner_role: "sme_infosec", start_at: "2026-11-05T00:00:00.000Z", due_at: "2026-11-10T00:00:00.000Z", ai_run_id: "run-1" })
    .returning()
    .get();
  const milestone = db.insert(S.project_milestones).values({ rfp_id: rfp.rfp_id, milestone_type: "internal_review", title: "Internal review", planned_at: "2026-11-15T00:00:00.000Z" }).returning().get();
  const deadline = db.insert(S.project_milestones).values({ rfp_id: rfp.rfp_id, milestone_type: "submission", title: "Submit", planned_at: "2026-11-20T22:00:00.000Z", source_deadline: true }).returning().get();
  const form = db.insert(S.required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Form B: Pricing Sheet", kind: "form", timing: "with_bid" }).returning().get();
  return { db, rfp_id: rfp.rfp_id, task_id: task.task_id, milestone_id: milestone.milestone_id, deadline_id: deadline.milestone_id, form_id: form.required_artifact_id };
}

type Name = keyof typeof PLAN_ACTIONS;
const def = (name: Name) => PLAN_ACTIONS[name] as unknown as ActionDef;
/** What the card would say, as the act's own preview draws it for this person. */
const preview = (db: Db, name: Name, input: unknown, who: Principal = JOANNA) => def(name).preview!(def(name).input.parse(input), { db, principal: who });
const says = (db: Db, name: Name, input: unknown, who: Principal = JOANNA) => {
  const p = preview(db, name, input, who);
  if (isActionRefusal(p)) throw new Error(`${name} refused: ${p.message}`);
  return (p as ActionPreview).says;
};
const refusal = (db: Db, name: Name, input: unknown, who: Principal = JOANNA) => {
  const p = preview(db, name, input, who);
  return isActionRefusal(p) ? p.message : `drew: ${(p as ActionPreview).says}`;
};

describe("a Plan & assign card says what pressing does", () => {
  it("names the task and the person it goes to, or its role, and refuses a hand-off that changes nothing", () => {
    const { db, rfp_id, task_id } = setup();
    expect(says(db, "plan_assign_task", { rfp_id, task_id, owner_id: "p-neil" })).toBe('Give "Draft security answers" to Neil Brooks');
    // Anyone may take it themselves, roster or not.
    expect(says(db, "plan_assign_task", { rfp_id, task_id, owner_id: "joanna.neal" })).toBe('Give "Draft security answers" to Joanna Neal');
    expect(refusal(db, "plan_assign_task", { rfp_id, task_id, owner_id: null })).toBe('"Draft security answers" is with InfoSec expert already.');
    expect(refusal(db, "plan_assign_task", { rfp_id, task_id, owner_id: "p-nobody" })).toBe("That person isn't in the roster. Read who.team on Plan & assign for their id.");
    expect(refusal(db, "plan_assign_task", { rfp_id, task_id: "t-gone", owner_id: "p-neil" })).toBe("That task isn't on this RFP's plan. Read the plan again for its id.");
    assignTaskOwner(db, { rfp_id, task_id, owner_id: "p-neil", actor_id: "joanna.neal" });
    expect(says(db, "plan_assign_task", { rfp_id, task_id, owner_id: null })).toBe('Give "Draft security answers" back to its role, InfoSec expert');
  });

  it("names a status in the picker's words", () => {
    const { db, rfp_id, task_id, milestone_id } = setup();
    expect(says(db, "plan_set_task_status", { rfp_id, task_id, status: "complete" })).toBe('Set "Draft security answers" to Done');
    expect(refusal(db, "plan_set_task_status", { rfp_id, task_id, status: "not_started" })).toBe('"Draft security answers" is Not started already.');
    expect(refusal(db, "plan_set_task_status", { rfp_id, task_id, status: "finished" })).toMatch(/^That isn't a task status\. Use one of not_started, /);
    expect(says(db, "plan_set_milestone_status", { rfp_id, milestone_id, status: "waived" })).toBe('Set "Internal review" to Waived');
  });

  it("adds, renames and re-dates on the plan's own days, and keeps every day on or before the deadline", () => {
    const { db, rfp_id, task_id, milestone_id, deadline_id } = setup();
    expect(says(db, "plan_add_task", { rfp_id, title: "  Book   the courier ", due: "2026-11-18" })).toBe('Add "Book the courier" to the plan, due Nov 18');
    expect(refusal(db, "plan_add_task", { rfp_id, title: "Book the courier", due: "2026-11-21" })).toBe("That's after the submission deadline, Nov 20. Pick a day on or before it.");
    expect(refusal(db, "plan_add_task", { rfp_id, title: " ", due: "2026-11-18" })).toBe("Give it a name.");

    expect(says(db, "plan_edit_task", { rfp_id, task_id, title: "Draft the security answers", due: "2026-11-10" })).toBe('Rename "Draft security answers" to "Draft the security answers"');
    expect(says(db, "plan_edit_task", { rfp_id, task_id, title: "Draft security answers", due: "2026-11-12" })).toBe('Move "Draft security answers" to Nov 12');
    expect(says(db, "plan_edit_task", { rfp_id, task_id, title: "Security", due: "2026-11-12" })).toBe('Rename "Draft security answers" to "Security" and move it to Nov 12');
    expect(refusal(db, "plan_edit_task", { rfp_id, task_id, title: "Draft security answers", due: "2026-11-10" })).toBe('"Draft security answers" already has that name and due date. Nothing would change.');

    expect(says(db, "plan_edit_milestone", { rfp_id, milestone_id, title: "Red team", date: "2026-11-16" })).toBe('Rename "Internal review" to "Red team" and move it to Nov 16');
    expect(refusal(db, "plan_edit_milestone", { rfp_id, milestone_id: deadline_id, title: "Submit", date: "2026-11-19" })).toBe("This milestone is the submission deadline. Its date moves with the deadline in the RFP's details.");
    // Renaming the deadline milestone is fine: only its date is the deadline's.
    expect(says(db, "plan_edit_milestone", { rfp_id, milestone_id: deadline_id, title: "Submit to SGI", date: "2026-11-20" })).toBe('Rename "Submit" to "Submit to SGI"');
  });

  it("takes off only a task added by hand or one nobody started", () => {
    const { db, rfp_id, task_id } = setup();
    expect(says(db, "plan_remove_task", { rfp_id, task_id })).toBe('Take "Draft security answers" off the plan');
    setTaskStatus(db, { rfp_id, task_id, status: "in_progress", actor_id: "joanna.neal" });
    expect(refusal(db, "plan_remove_task", { rfp_id, task_id })).toBe('"Draft security answers" has started, so it stays on the plan. Set its status to Dropped instead.');
  });

  it("moves a required document, its name labelled as the buyer's words", () => {
    const { db, rfp_id, form_id } = setup();
    const p = preview(db, "plan_move_form", { rfp_id, required_artifact_id: form_id, kind: "document" }) as ActionPreview;
    expect(p).toMatchObject({ says: 'Move "Form B: Pricing Sheet" to Exhibits', from: "buyer_file", shows: { before: "Forms", after: "Exhibits" } });
    expect(refusal(db, "plan_move_form", { rfp_id, required_artifact_id: form_id, kind: "form" })).toBe('"Form B: Pricing Sheet" is already under Forms.');
  });

  it("counts the documents a sort would read, and refuses when every one is sorted", () => {
    const { db, rfp_id } = setup();
    expect(refusal(db, "plan_sort_forms", { rfp_id })).toBe("Every required document on this RFP is sorted already.");
    db.insert(S.required_artifacts).values([{ rfp_id, name: "W-9" }, { rfp_id, name: "Insurance certificate" }]).run();
    expect(says(db, "plan_sort_forms", { rfp_id })).toBe("Sort 2 required documents on SGI 26-26 into Forms and Exhibits");
  });

  it("says a plan drawn again replaces the one there, and refuses an RFP not yet pursued", () => {
    const { db, rfp_id } = setup();
    expect(says(db, "plan_draw", { rfp_id })).toBe("Draw the plan for SGI 26-26 again, replacing its 1 task and 2 milestones");
    db.delete(S.tasks).run();
    db.delete(S.project_milestones).run();
    expect(says(db, "plan_draw", { rfp_id })).toBe("Draft the plan for SGI 26-26");
    const early = setup("decision_pending");
    expect(refusal(early.db, "plan_draw", { rfp_id: early.rfp_id })).toBe('Only an RFP being pursued gets a plan. This one is at "Decision pending".');
  });

  it("counts the kick-off answers, and says what changes in the questions every plan asks", () => {
    const { db, rfp_id } = setup();
    expect(says(db, "plan_save_kickoff_answers", { rfp_id, answers: { services: "Collections for SGI.", incumbent: "New business.", nope: "Ignored" }, asked: [] })).toBe(
      "Save 2 of 13 kick-off answers for SGI 26-26",
    );
    expect(refusal(db, "plan_save_kickoff_answers", { rfp_id, answers: { services: "  " }, asked: [] })).toBe("Answer at least one kick-off question, by its id from Plan & assign.");
    expect(says(db, "plan_set_kickoff_questions", { questions: [{ id: "services", text: "Describe the services we are bidding on." }, { id: null, text: "Who decides for the buyer?" }] }, NIKKI)).toBe(
      "Change the kick-off questions every plan asks: 1 question added and 12 removed",
    );
  });
});

describe("a Plan & assign card at the press", () => {
  it("runs as drawn, for the person who asked for it", async () => {
    const { db, rfp_id, task_id } = setup();
    const card = await mintCard(db, def("plan_assign_task"), JOANNA, { rfp_id, task_id, owner_id: "p-neil" });
    expect(card).toMatchObject({ ok: true, says: 'Give "Draft security answers" to Neil Brooks' });
    if (!card.ok) return;
    expect(await press(db, JOANNA, { card_id: card.card_id, decision: "accepted" })).toMatchObject({ ok: true, message: "Task assigned." });
    expect(db.select().from(S.tasks).where(eq(S.tasks.task_id, task_id)).get()!.owner_id).toBe("p-neil");
  });

  it("moves on when what the card read changed, and runs nothing", async () => {
    const { db, rfp_id, task_id } = setup();
    const card = await mintCard(db, def("plan_set_task_status"), JOANNA, { rfp_id, task_id, status: "complete" });
    if (!card.ok) throw new Error(card.message);
    // Someone renames the task on the page while the card waits.
    editTask(db, { rfp_id, task_id, title: "Draft the InfoSec answers", actor_id: "neil.brooks" });
    expect(await press(db, JOANNA, { card_id: card.card_id, decision: "accepted" })).toMatchObject({ ok: false, code: "moved_on" });
    expect(db.select().from(S.tasks).where(eq(S.tasks.task_id, task_id)).get()!.status).toBe("not_started");
  });

  it("moves on in the preview's own words when the act would no longer change anything", async () => {
    const { db, rfp_id, task_id } = setup();
    const card = await mintCard(db, def("plan_assign_task"), JOANNA, { rfp_id, task_id, owner_id: "p-neil" });
    if (!card.ok) throw new Error(card.message);
    assignTaskOwner(db, { rfp_id, task_id, owner_id: "p-neil", actor_id: "neil.brooks" });
    expect(await press(db, JOANNA, { card_id: card.card_id, decision: "accepted" })).toMatchObject({ ok: false, code: "moved_on", message: '"Draft security answers" is with Neil Brooks already.' });
  });

  it("makes no card for an act that would change nothing", async () => {
    const { db, rfp_id, task_id } = setup();
    expect(await mintCard(db, def("plan_set_task_status"), JOANNA, { rfp_id, task_id, status: "not_started" })).toMatchObject({ ok: false, code: "invalid_input", message: '"Draft security answers" is Not started already.' });
    expect(db.select().from(S.proposed_changes).all()).toEqual([]);
  });
});
