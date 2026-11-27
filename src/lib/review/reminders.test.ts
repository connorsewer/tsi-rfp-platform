import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { accounts, people, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { openActs } from "@/lib/today/acts";
import { expertReminders, recordReminderCopy, reminderText, REMIND_WITHIN_MS } from "./reminders";
import { actorId } from "@/lib/people/ids";

const HOUR = 3_600_000;
const now = new Date("2026-10-26T18:00:00Z");

function setup() {
  const db: Db = openDb(":memory:");
  const rfp = (name: string, writers: string[] = []) =>
    db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "Buyer", line_of_business: "ARM", lifecycle_state: "drafting", proposal_writer_ids: writers }).returning().get();
  const person = (name: string) => db.insert(people).values({ name }).returning().get();
  const ask = (rfp_id: string, expert: string, subject: string, dueIn: number, by = "nikki.parker", status: "awaiting_response" | "answered" = "awaiting_response") =>
    db
      .insert(sme_questions)
      .values({ rfp_id, domain: "information_security", sme_person_id: expert, subject, body: subject, status, dispatch_approved_by: by, dispatch_approved_at: now.toISOString(), due_at: new Date(now.getTime() + dueIn).toISOString() })
      .returning()
      .get();
  return { db, rfp, person, ask };
}

describe("D-304 expert reminders", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("groups the late and nearly due asks by expert across RFPs, for the person who sent them", () => {
    const { db, rfp, person, ask } = setup();
    const a = rfp("Saskatchewan");
    const b = rfp("Denver Health");
    const dani = person("Danielle (Dani) Smathers");
    const mike = person("Mike Morris");
    ask(a.rfp_id, dani.person_id, "Do you encrypt data at rest?", -2 * HOUR);
    ask(b.rfp_id, dani.person_id, "Is MFA on every vendor account?", 20 * HOUR);
    // Not yet near, answered, or another person's: none of these remind.
    ask(a.rfp_id, mike.person_id, "Where are backups held?", REMIND_WITHIN_MS + HOUR);
    ask(a.rfp_id, mike.person_id, "Who signs?", -HOUR, "nikki.parker", "answered");
    ask(b.rfp_id, mike.person_id, "Pen test?", HOUR, "neil.brooks");

    const all = expertReminders(db, now);
    const nikki = all.filter((r) => r.remind === "nikki.parker");
    expect(nikki).toHaveLength(1);
    expect(nikki[0].name).toBe("Danielle (Dani) Smathers");
    expect(nikki[0].asks.map((x) => [x.rfp_name, x.overdue])).toEqual([["Saskatchewan", true], ["Denver Health", false]]);
    expect(all.filter((r) => r.remind === "neil.brooks").map((r) => r.name)).toEqual(["Mike Morris"]);
  });

  it("falls to the RFP's Writer when the sender has left or only views, and to nobody without one", () => {
    const { db, rfp, person, ask } = setup();
    const writer = person("Joana Budish");
    const gone = person("Pat Left");
    db.insert(accounts).values({ person_id: gone.person_id, actor_id: "pat.left", role: "writer", turned_off_at: now.toISOString() }).run();
    const dani = person("Dani Smathers");
    const withWriter = rfp("With a writer", [writer.person_id]);
    const without = rfp("No writer");
    ask(withWriter.rfp_id, dani.person_id, "One", HOUR, "pat.left");
    ask(without.rfp_id, dani.person_id, "Two", HOUR, "pat.left");
    const all = expertReminders(db, now);
    expect(all.map((r) => [r.remind, r.asks.map((a) => a.rfp_name)])).toEqual([[writer.person_id, ["With a writer"]]]);
  });

  it("writes the message in the sender's voice, with the D-300 due words and never a link", () => {
    const { db, rfp, person, ask } = setup();
    const dani = person("Danielle (Dani) Smathers");
    ask(rfp("Saskatchewan").rfp_id, dani.person_id, "Do you encrypt data at rest?", -2 * HOUR);
    const [r] = expertReminders(db, now);
    const text = reminderText(db, r, "Nikki Parker", now);
    expect(text).toMatch(/^Hi Dani,/);
    expect(text).toContain("- Saskatchewan: Do you encrypt data at rest? It was due by Mon, Oct 26, 11:00 AM Central time.");
    // No link yet, so no promise of one: the person makes it on the page first.
    expect(text).not.toMatch(/stopped working|send you a new one/);
    expect(text).not.toMatch(/\/r\//);
    expect(text.trim().endsWith("Nikki")).toBe(true);
  });

  it("rests the row a day after a copy, under Waiting on others, and takes the expert's asks out of the sender's waiting rows", () => {
    const { db, rfp, person, ask } = setup();
    const dani = person("Dani Smathers");
    const a = rfp("Saskatchewan");
    const q = ask(a.rfp_id, dani.person_id, "Do you encrypt data at rest?", -2 * HOUR);
    const viewer = { ids: [actorId("nikki.parker")], keeper: false };
    const before = openActs(db, viewer, now);
    // D-332: late since this morning, so it sits in the Late group, as its words say.
    expect(before.find((x) => x.id === `remind_expert:${dani.person_id}`)).toMatchObject({ title: "Remind Dani Smathers", group: "overdue", evidenceSummary: expect.stringMatching(/^A request you sent Dani Smathers is late\./) });
    expect(before.some((x) => x.id === `waiting_sme:${q.sme_question_id}`)).toBe(false);
    // Someone else still sees it waiting.
    expect(openActs(db, { ids: [actorId("neil.brooks")], keeper: false }, now).some((x) => x.id === `waiting_sme:${q.sme_question_id}`)).toBe(true);

    // The copy is stamped with the real clock: pin it, or a copy after 11 PM Chicago time reads "yesterday" an hour later.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    recordReminderCopy(db, { actor_id: "nikki.parker", person_id: dani.person_id, sme_question_ids: [q.sme_question_id] });
    const copied = db.select().from(workflow_events).all().find((e) => e.event_type === "expert.reminder_copied")!;
    expect(copied.metadata).toMatchObject({ sent: false });
    const rested = openActs(db, viewer, new Date(Date.parse(copied.event_at) + HOUR)).find((x) => x.id === `remind_expert:${dani.person_id}`);
    expect(rested?.group).toBe("waiting");
    expect(rested?.objectLabel).toMatch(/^You copied the reminder at \d{1,2}:\d{2} [AP]M · 1 open request$/);
    expect(openActs(db, viewer, new Date(Date.parse(copied.event_at) + 25 * HOUR)).find((x) => x.id === `remind_expert:${dani.person_id}`)?.group).toBe("overdue");
  });

  it("rests the row for the RFP's Writer after the Writer copies it", () => {
    const { db, rfp, person, ask } = setup();
    const writer = person("Joana Budish");
    db.insert(accounts).values({ person_id: writer.person_id, actor_id: "joana.budish", role: "writer" }).run();
    const gone = person("Pat Left");
    db.insert(accounts).values({ person_id: gone.person_id, actor_id: "pat.left", role: "writer", turned_off_at: now.toISOString() }).run();
    const dani = person("Dani Smathers");
    const q = ask(rfp("With a writer", [writer.person_id]).rfp_id, dani.person_id, "One", HOUR, "pat.left");
    const [r] = expertReminders(db, now);
    expect(r.remind).toBe(writer.person_id);
    // The Writer signs in as joana.budish; the row is theirs by person id.
    recordReminderCopy(db, { actor_id: "joana.budish", person_id: dani.person_id, sme_question_ids: [q.sme_question_id], remind: r.remind });
    const at = new Date(Date.parse(db.select().from(workflow_events).all().find((e) => e.event_type === "expert.reminder_copied")!.event_at) + HOUR);
    expect(expertReminders(db, at)[0].copied_at).not.toBeNull();
  });

  it("with sign-in on, an approver with no account doesn't take the row: the Writer does", () => {
    const { db, rfp, person, ask } = setup();
    const writer = person("Joana Budish");
    db.insert(accounts).values({ person_id: writer.person_id, actor_id: "joana.budish", role: "writer" }).run();
    ask(rfp("With a writer", [writer.person_id]).rfp_id, person("Dani Smathers").person_id, "One", HOUR, "no.account");
    const was = process.env.SIGN_IN;
    process.env.SIGN_IN = "on";
    try {
      expect(expertReminders(db, now).map((r) => r.remind)).toEqual([writer.person_id]);
    } finally {
      if (was === undefined) delete process.env.SIGN_IN;
      else process.env.SIGN_IN = was;
    }
  });

  it("shows at most five rows, the rest as one", () => {
    const { db, rfp, person, ask } = setup();
    const a = rfp("Saskatchewan");
    for (let k = 0; k < 7; k++) ask(a.rfp_id, person(`Expert ${k}`).person_id, `Q${k}`, HOUR + k);
    const rows = openActs(db, { ids: [actorId("nikki.parker")], keeper: false }, now).filter((x) => x.kind === "remind_expert");
    expect(rows).toHaveLength(5);
    expect(rows.find((x) => x.id === "remind_expert:more")?.title).toBe("3 more experts to remind");
    expect(rows.at(-1)?.id).toBe("remind_expert:more");
  });
});
