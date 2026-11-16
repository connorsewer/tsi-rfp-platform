import { clearFixturePeople, seedAccounts, seedPeople } from "@/test/people";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { people, review_requests, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { createReviewRequest } from "@/lib/review/review-links";
import { smtpMailer, siteUrl, type Mail, type Mailer } from "./mailer";
import { composeLinkEmail, emailLink, linkNote, sendReminders, sendTestEmail } from "./send";
import { emailSetting, emailState, ownsEmail, setEmailOn, setEmailOwner } from "./setting";

const ENV = { APP_URL: "https://rfx.example.com/" };

function fakeMailer(opts: { configured?: boolean; fail?: string } = {}): Mailer & { sent: Mail[] } {
  const sent: Mail[] = [];
  return {
    sent,
    configured: () => opts.configured ?? true,
    async send(mail) {
      if (opts.fail) return { ok: false, message: opts.fail };
      sent.push(mail);
      return { ok: true, id: `m${sent.length}` };
    },
  };
}

function seed() {
  const db: Db = openDb(":memory:");
  // The fixture people would add a second Joana Silva; she and Nikki sign in instead, as live (D-447).
  clearFixturePeople(db);
  const joana = db.insert(people).values({ name: "Joana Silva", email: "joana@tsico.com" }).returning().get();
  const dana = db.insert(people).values({ name: "Dana Lee", email: "dana@tsico.com" }).returning().get();
  const noMail = db.insert(people).values({ name: "Pat Moss" }).returning().get();
  seedAccounts(db, { person_id: joana.person_id, actor_id: "joana.silva" });
  seedPeople(db, "nikki.parker");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Collections services", issuer_name: "City of Testing", line_of_business: "TSI_CANADA", lifecycle_state: "domain_review" }).returning().get();
  const q = db
    .insert(sme_questions)
    .values({ rfp_id: rfp.rfp_id, domain: "security", subject: "Do we encrypt backups?", body: "Hi Dana,\n\nDo we encrypt backups at rest?", status: "awaiting_response", sme_person_id: dana.person_id, due_at: "2026-09-28T23:59:00.000Z" })
    .returning()
    .get();
  return { db, joana, dana, noMail, rfp, q };
}

function questionLink(s: ReturnType<typeof seed>, now = new Date("2026-09-25T12:00:00Z")) {
  const r = createReviewRequest(s.db, { target_type: "sme_question", target_id: s.q.sme_question_id, reviewer_person_id: s.dana.person_id, requested_by: "nikki.parker", requested_action: s.q.subject, due_at: s.q.due_at, now });
  if (!r.ok) throw new Error(r.message);
  return r;
}

describe("the email setting (D-142)", () => {
  it("starts off, owned by Joana, and says what it needs", () => {
    const { db, joana } = seed();
    expect(emailSetting(db)).toMatchObject({ on: false, owner: { person_id: joana.person_id } });
    expect(emailState(db, fakeMailer(), ENV)).toBe("off");
    setEmailOn(db, { on: true, actor_id: "joana.silva" });
    expect(emailState(db, fakeMailer({ configured: false }), ENV)).toBe("not_set_up");
    expect(emailState(db, fakeMailer(), {})).toBe("not_set_up");
    expect(emailState(db, fakeMailer(), ENV)).toBe("on");
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "email.setting_changed")).all()).toHaveLength(1);
  });

  it("moves ownership to another person", () => {
    const { db, joana, dana } = seed();
    expect(ownsEmail(db, joana.person_id)).toBe(true);
    expect(setEmailOwner(db, { person_id: dana.person_id, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(ownsEmail(db, joana.person_id)).toBe(false);
    expect(ownsEmail(db, dana.person_id)).toBe(true);
    expect(setEmailOwner(db, { person_id: "nobody", actor_id: "nikki.parker" }).ok).toBe(false);
  });
});

describe("emailing a link (D-142)", () => {
  it("sends nothing while email is off, and the maker pastes the link", async () => {
    const s = seed();
    const link = questionLink(s);
    const m = fakeMailer();
    const out = await emailLink(s.db, { kind: "expert_question", person_id: s.dana.person_id, path: link.path, requested_by: "nikki.parker", review_ids: [link.request.review_id] }, { mailer: m, env: ENV });
    expect(out).toMatchObject({ sent: false, why: "off" });
    expect(m.sent).toHaveLength(0);
    expect(linkNote(out, "Paste it.")).toBe("Paste it.");
  });

  it("emails the expert the approved body and the link, and records it without the link", async () => {
    const s = seed();
    setEmailOn(s.db, { on: true, actor_id: "joana.silva" });
    const link = questionLink(s);
    const m = fakeMailer();
    const out = await emailLink(
      s.db,
      { kind: "expert_question", person_id: s.dana.person_id, path: link.path, requested_by: "nikki.parker", review_ids: [link.request.review_id], rfp_id: s.rfp.rfp_id, due_at: s.q.due_at, expires_at: link.request.expires_at, topic: s.q.subject, body: s.q.body },
      { mailer: m, env: ENV },
    );
    expect(out).toEqual({ sent: true, to: "Dana Lee" });
    expect(linkNote(out, "Paste it.")).toBe("Emailed to Dana Lee.");
    const mail = m.sent[0];
    expect(mail.to).toBe("dana@tsico.com");
    expect(mail.subject).toBe("Question from Nikki Parker: Do we encrypt backups?");
    expect(mail.text).toContain(`https://rfx.example.com${link.path}`);
    // The body greets Dana already, so no second greeting.
    expect(mail.text.startsWith("Hi Dana,\n\nDo we encrypt")).toBe(true);
    const events = s.db.select().from(workflow_events).where(eq(workflow_events.event_type, "email.sent")).all();
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events[0])).not.toContain(link.token);
    expect(events[0].metadata).toMatchObject({ kind: "expert_question", review_ids: [link.request.review_id] });
  });

  it("tells the maker when the person has no address or the relay refuses", async () => {
    const s = seed();
    setEmailOn(s.db, { on: true, actor_id: "joana.silva" });
    const none = await emailLink(s.db, { kind: "library_review", person_id: s.noMail.person_id, path: "/r/x", requested_by: "nikki.parker", review_ids: [] }, { mailer: fakeMailer(), env: ENV });
    expect(none).toMatchObject({ sent: false, why: "no_address" });
    expect(linkNote(none, "")).toContain("Pat Moss has no email address on People.");
    const refused = await emailLink(s.db, { kind: "recheck", person_id: s.dana.person_id, path: "/r/x", requested_by: "nikki.parker", review_ids: ["r1"], count: 3 }, { mailer: fakeMailer({ fail: "535 auth failed" }), env: ENV });
    expect(refused).toMatchObject({ sent: false, why: "failed" });
    expect(linkNote(refused, "")).toBe("The email to Dana Lee did not go (535 auth failed). Paste the link to them.");
    expect(s.db.select().from(workflow_events).where(eq(workflow_events.event_type, "email.failed")).all()).toHaveLength(1);
  });

  it("names a packet's count in the subject", async () => {
    const s = seed();
    setEmailOn(s.db, { on: true, actor_id: "joana.silva" });
    const m = fakeMailer();
    await emailLink(s.db, { kind: "recheck", person_id: s.dana.person_id, path: "/r/p", requested_by: "nikki.parker", review_ids: ["a", "b"], count: 2 }, { mailer: m, env: ENV });
    expect(m.sent[0].subject).toBe("2 library answers are due for a recheck");
  });
});

describe("reminders (D-142)", () => {
  it("reminds once when an emailed link is overdue and still open", async () => {
    const s = seed();
    setEmailOn(s.db, { on: true, actor_id: "joana.silva" });
    const link = questionLink(s);
    const m = fakeMailer();
    await emailLink(s.db, { kind: "expert_question", person_id: s.dana.person_id, path: link.path, requested_by: "nikki.parker", review_ids: [link.request.review_id], topic: s.q.subject }, { mailer: m, env: ENV });
    expect(await sendReminders(s.db, { mailer: m, env: ENV, now: new Date("2026-09-27T12:00:00Z") })).toBe(0);
    const late = new Date("2026-09-30T12:00:00Z");
    expect(await sendReminders(s.db, { mailer: m, env: ENV, now: late })).toBe(1);
    expect(m.sent[1].subject).toContain("Reminder: the question from Nikki Parker");
    expect(m.sent[1].text).not.toContain("/r/");
    expect(await sendReminders(s.db, { mailer: m, env: ENV, now: late })).toBe(0);
  });

  it("does not remind once the review is recorded", async () => {
    const s = seed();
    setEmailOn(s.db, { on: true, actor_id: "joana.silva" });
    const link = questionLink(s);
    const m = fakeMailer();
    await emailLink(s.db, { kind: "expert_question", person_id: s.dana.person_id, path: link.path, requested_by: "nikki.parker", review_ids: [link.request.review_id] }, { mailer: m, env: ENV });
    s.db.update(review_requests).set({ status: "completed" }).where(eq(review_requests.review_id, link.request.review_id)).run();
    expect(await sendReminders(s.db, { mailer: m, env: ENV, now: new Date("2026-09-30T12:00:00Z") })).toBe(0);
  });
});

describe("the mailer", () => {
  it("is set up only with both variables, and EMAIL=off stops it", () => {
    expect(smtpMailer({}).configured()).toBe(false);
    const env = { SMTP_URL: "smtp://u:p@localhost:2525", EMAIL_FROM: "TSI RFX <rfx@example.com>" };
    expect(smtpMailer(env).configured()).toBe(true);
    expect(smtpMailer({ ...env, EMAIL: "off" }).configured()).toBe(false);
  });

  it("finds the site's address", () => {
    expect(siteUrl({ APP_URL: "https://a.example.com/" })).toBe("https://a.example.com");
    expect(siteUrl({ RAILWAY_PUBLIC_DOMAIN: "x.up.railway.app" })).toBe("https://x.up.railway.app");
    expect(siteUrl({})).toBeNull();
  });

  it("sends a test to the person asking", async () => {
    const s = seed();
    const m = fakeMailer();
    expect((await sendTestEmail(s.db, { to_name: "Joana Silva", to: "joana@tsico.com", actor_id: "joana.silva" }, { mailer: m, env: ENV })).ok).toBe(true);
    expect(m.sent[0].to).toBe("joana@tsico.com");
    expect((await sendTestEmail(s.db, { to_name: "Joana Silva", to: null, actor_id: "joana.silva" }, { mailer: m, env: ENV })).ok).toBe(false);
  });

  it("greets a person by the name they go by", async () => {
    const mail = composeLinkEmail({ kind: "answer_review", person_id: "p1", path: "/r/x", requested_by: "nikki.parker", review_ids: [], url: "https://rfx.example.com/r/x", to_name: "Danielle (Dani) Smathers", from_name: "Nikki Parker", rfp: null });
    expect(mail.text.startsWith("Hi Dani,\n\n")).toBe(true);
    const s = seed();
    const m = fakeMailer();
    await sendTestEmail(s.db, { to_name: "Danielle (Dani) Smathers", to: "dani@tsico.com", actor_id: "joana.silva" }, { mailer: m, env: ENV });
    expect(m.sent[0].text.startsWith("Hi Dani,\n\n")).toBe(true);
  });
});
