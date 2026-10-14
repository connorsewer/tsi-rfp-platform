import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { startPractice } from "@/lib/tour/practice";
import { ITEM_KINDS, NOT_FOUND, type AskItem } from "./items";
import { ITEM_PAGE, itemPath } from "./item-path";
import { previewItem } from "./item-preview";
import { viewAt } from "./views";

// R2 touch: a tray chip's preview reads the record as the person, through its own page, and nothing else.

const W1: Principal = { person_id: "p-w1", actor_id: "wendy.one", role: "writer", via: "ask", correlation_id: "ask.wendy.one" };
const W2: Principal = { person_id: "p-w2", actor_id: "will.two", role: "writer", via: "ask", correlation_id: "ask.will.two" };

const db = openDb(":memory:");
const harbor = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor", issuer_name: "Harbor County", lifecycle_state: "drafting", submission_deadline: "2026-11-02T22:00:00.000Z", submission_timezone: "America/Chicago" }).returning().get();
const dock = db.insert(S.rfp_opportunities).values({ rfp_name: "Dock", issuer_name: "Dock Authority", lifecycle_state: "drafting" }).returning().get();
const task = db.insert(S.tasks).values({ rfp_id: harbor.rfp_id, task_type: "gates", title: "Gates review", status: "in_progress", start_at: "2026-10-12T00:00:00.000Z", due_at: "2026-10-14T00:00:00.000Z" }).returning().get();
const milestone = db.insert(S.project_milestones).values({ rfp_id: harbor.rfp_id, milestone_type: "gates", title: "Gates done", planned_at: "2026-10-15T00:00:00.000Z" }).returning().get();
// A buyer's line nobody has looked at yet, carrying what a review link looks like.
const question = db
  .insert(S.requirements)
  .values({ rfp_id: harbor.rfp_id, ordinal: 0, requirement_text: "Describe your call recording. Send it to /r/AbCdEf0123456789xyz.", normalized_requirement: "describe your call recording.", category: "security", source_label: "1.1" })
  .returning()
  .get();
const entry = db.insert(S.content_items).values({ title: "Call recording", content_type: "atomic_answer", content_text_or_reference: "Calls are kept for 90 days.", content_hash: "h", origin: "library_doc", trust_status: "approved_trusted" }).returning().get();
const practice = startPractice(db, W1.actor_id, new Date("2026-10-09T15:00:00Z"));
const practiceLine = db.select().from(S.requirements).all().find((r) => r.rfp_id === practice)!;

/** Every table's row count, to show a preview writes nothing. */
const counts = () =>
  Object.fromEntries(
    (db.$client.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'").all() as Array<{ name: string }>).map(({ name }) => [
      name,
      (db.$client.prepare(`select count(*) as n from "${name}"`).get() as { n: number }).n,
    ]),
  );

describe("a tray chip's preview (R2 touch)", () => {
  it("shows a task's owner, due day and status, and where it is", async () => {
    expect(await previewItem(db, W1, { kind: "task", id: task.task_id, rfp_id: harbor.rfp_id })).toEqual({
      found: true,
      label: "Gates review",
      page: "Harbor · Plan & assign",
      fields: [
        { label: "Due", day: "2026-10-14T00:00:00.000Z" },
        { label: "Status", text: "In progress" },
      ],
    });
    expect(await previewItem(db, W1, { kind: "milestone", id: milestone.milestone_id, rfp_id: harbor.rfp_id })).toMatchObject({ found: true, label: "Gates done", fields: [{ label: "Planned", day: "2026-10-15T00:00:00.000Z" }, { label: "Status", text: "Not started" }] });
  });

  it("marks a question's words as the buyer's, and takes out a review link (O1)", async () => {
    const got = await previewItem(db, W1, { kind: "question", id: question.requirement_id, rfp_id: harbor.rfp_id });
    expect(got).toMatchObject({ found: true, label: "Question 1.1", page: "Harbor · Answers", words: { outside: "buyer_file" } });
    const words = (got as { words: { text: string } }).words.text;
    expect(words).toContain("Describe your call recording.");
    expect(words).toContain("/r/[link removed]");
    expect(JSON.stringify(got)).not.toContain("AbCdEf0123456789xyz");
  });

  it("shows a library entry's trust, version and words, and an RFP's issuer, stage and deadline in its zone", async () => {
    expect(await previewItem(db, W1, { kind: "library", id: entry.content_item_id })).toMatchObject({
      found: true,
      label: "Call recording",
      page: "Library entry",
      words: { text: "Calls are kept for 90 days." },
      fields: [{ label: "Trust" }, { label: "Version", text: "1" }],
    });
    expect(await previewItem(db, W1, { kind: "rfp", id: harbor.rfp_id })).toEqual({
      found: true,
      label: "Harbor",
      page: "The RFP",
      fields: [
        { label: "Issuer", text: "Harbor County" },
        { label: "Stage", text: "Draft" },
        { label: "Due", deadline: "2026-11-02T22:00:00.000Z", zone: "America/Chicago" },
      ],
    });
  });

  it("reads a forged id, a record on another RFP, another's practice RFP and a mismatched RFP all as not found (O2)", async () => {
    const none = { found: false, says: NOT_FOUND };
    const asked: AskItem[] = [
      { kind: "task", id: "00000000-0000-4000-8000-000000000000", rfp_id: harbor.rfp_id },
      { kind: "task", id: task.task_id, rfp_id: dock.rfp_id },
      { kind: "milestone", id: milestone.milestone_id, rfp_id: dock.rfp_id },
      { kind: "question", id: question.requirement_id, rfp_id: dock.rfp_id },
      { kind: "task", id: task.task_id },
      { kind: "rfp", id: harbor.rfp_id, rfp_id: dock.rfp_id },
      { kind: "library", id: entry.content_item_id, rfp_id: harbor.rfp_id },
      { kind: "rfp", id: practice },
      { kind: "question", id: practiceLine.requirement_id, rfp_id: practice },
    ];
    for (const item of asked.slice(0, 7)) expect(await previewItem(db, W1, item), JSON.stringify(item)).toEqual(none);
    for (const item of asked.slice(7)) expect(await previewItem(db, W2, item), JSON.stringify(item)).toEqual(none);
    // Its owner sees their own practice RFP.
    expect(await previewItem(db, W1, { kind: "rfp", id: practice })).toMatchObject({ found: true });
  });

  it("writes nothing", async () => {
    const before = counts();
    await previewItem(db, W1, { kind: "task", id: task.task_id, rfp_id: harbor.rfp_id });
    await previewItem(db, W1, { kind: "question", id: question.requirement_id, rfp_id: harbor.rfp_id });
    await previewItem(db, W2, { kind: "rfp", id: practice });
    expect(counts()).toEqual(before);
  });

  it("names each kind's page by its view's title, for the chip's link", () => {
    for (const kind of ITEM_KINDS) {
      const path = new URL(itemPath({ kind, id: "x", rfp_id: "r" }), "http://app.local").pathname;
      expect(viewAt(path)?.view.title, kind).toBe(ITEM_PAGE[kind]);
    }
  });
});
