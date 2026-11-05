import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { expert_pages, people, requirements, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { makeExpertRequest } from "./expert-desk";
import { copyPageLink, isLinkPreview, markPageOpened, openPageFor, remakePage, stopPage } from "./expert-page";
import { expertLinkRows } from "./expert-links";
import { pageByToken, reviewPath } from "./review-links";

const KEY = "a test key that is long enough for the seal 2026";
const now = new Date();
const later = (n: number) => new Date(now.getTime() + n * 24 * 60 * 60 * 1000);

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "UCLA Health", issuer_name: "UCLA", line_of_business: "HCRCM", submission_deadline: later(10).toISOString() }).returning().get();
  const mike = db.insert(people).values({ name: "Mike Morris", department: "IT" }).returning().get();
  const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Q", normalized_requirement: "Q", category: "security", source_label: "4.1" }).returning().get();
  const q = db
    .insert(sme_questions)
    .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, domain: "information_security", sme_person_id: mike.person_id, subject: "Encryption at rest?", body: "Body", status: "awaiting_response", dispatch_approved_at: now.toISOString(), dispatch_approved_by: "nikki.parker", due_at: later(3).toISOString() })
    .returning()
    .get();
  const send = () => {
    const r = makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: mike.person_id, requested_by: "nikki.parker", due_at: q.due_at });
    if (!r.ok) throw new Error(r.message);
    return r;
  };
  return { db, mike, send };
}

const copies = (db: Db) => db.select().from(workflow_events).where(eq(workflow_events.event_type, "expert_page.link_copied")).all();

afterEach(() => vi.unstubAllEnvs());

describe("Copy link (D-341)", () => {
  it("shows the person's own link again, sealed for its row, and records each copy without the link", () => {
    vi.stubEnv("SECRETS_KEY", KEY);
    const { db, mike, send } = seed();
    send();
    const made = remakePage(db, { person_id: mike.person_id, actor_id: "nikki.parker" });
    if (!made.ok) throw new Error(made.message);
    const row = openPageFor(db, mike.person_id)!;
    // Never in clear: sealed, and the hash stays the only lookup.
    expect(row.token_sealed).toMatch(/^enc:v2:/);
    expect(row.token_sealed).not.toContain(made.token);
    expect(pageByToken(db, made.token)?.page_id).toBe(row.page_id);

    const first = copyPageLink(db, { person_id: mike.person_id, actor_id: "sarah.anderson" });
    expect(first).toMatchObject({ ok: true, path: reviewPath(made.token), made_by: "nikki.parker", last_copy: null });
    const second = copyPageLink(db, { person_id: mike.person_id, actor_id: "nikki.parker" });
    expect(second.ok && second.last_copy?.by).toBe("sarah.anderson");
    const events = copies(db);
    expect(events).toHaveLength(2);
    for (const e of events) expect(JSON.stringify(e)).not.toContain(made.token);
  });

  it("says why it cannot show a link: made before Signet kept links, no key, stopped, expired, or none", () => {
    const { db, mike, send } = seed();
    expect(copyPageLink(db, { person_id: mike.person_id, actor_id: "nikki.parker" })).toEqual({ ok: false, reason: "none" });
    // Made while SECRETS_KEY was not set: nothing is kept.
    send();
    expect(openPageFor(db, mike.person_id)!.token_sealed).toBeNull();
    expect(copyPageLink(db, { person_id: mike.person_id, actor_id: "nikki.parker" })).toEqual({ ok: false, reason: "not_kept" });
    // Kept under one key, then the key went away.
    vi.stubEnv("SECRETS_KEY", KEY);
    remakePage(db, { person_id: mike.person_id, actor_id: "nikki.parker" });
    vi.stubEnv("SECRETS_KEY", "");
    expect(copyPageLink(db, { person_id: mike.person_id, actor_id: "nikki.parker" })).toEqual({ ok: false, reason: "cannot_open" });
    // A sealed value moved to another row does not open there.
    vi.stubEnv("SECRETS_KEY", KEY);
    const page = openPageFor(db, mike.person_id)!;
    db.update(expert_pages).set({ expires_at: now.toISOString() }).where(eq(expert_pages.page_id, page.page_id)).run();
    expect(copyPageLink(db, { person_id: mike.person_id, actor_id: "nikki.parker" })).toEqual({ ok: false, reason: "expired" });
    db.update(expert_pages).set({ expires_at: later(5).toISOString() }).where(eq(expert_pages.page_id, page.page_id)).run();
    stopPage(db, { person_id: mike.person_id, actor_id: "nikki.parker" });
    expect(copyPageLink(db, { person_id: mike.person_id, actor_id: "nikki.parker" })).toEqual({ ok: false, reason: "stopped" });
    expect(copies(db)).toHaveLength(0);
  });

  it("does not open a sealed link copied into another person's row", () => {
    vi.stubEnv("SECRETS_KEY", KEY);
    const { db, mike, send } = seed();
    send();
    const lisa = db.insert(people).values({ name: "Lisa Reese" }).returning().get();
    const mine = openPageFor(db, mike.person_id)!;
    db.insert(expert_pages).values({ token_hash: "x", token_sealed: mine.token_sealed, person_id: lisa.person_id, created_by: "nikki.parker", expires_at: later(5).toISOString() }).run();
    expect(copyPageLink(db, { person_id: lisa.person_id, actor_id: "nikki.parker" })).toEqual({ ok: false, reason: "cannot_open" });
  });

  it("keeps the date the link was last opened, at most once an hour, for the row on People", () => {
    const { db, mike, send } = seed();
    send();
    expect(expertLinkRows(db)[0].last_opened).toBeNull();
    const page = openPageFor(db, mike.person_id)!;
    markPageOpened(db, page, now);
    const once = openPageFor(db, mike.person_id)!;
    expect(once.last_opened_at).toBe(now.toISOString());
    markPageOpened(db, once, new Date(now.getTime() + 10 * 60 * 1000));
    expect(openPageFor(db, mike.person_id)!.last_opened_at).toBe(now.toISOString());
    expect(expertLinkRows(db)[0].last_opened).toBe(now.toISOString());
  });

  it("keeps no copy of a stopped link, and the row says whether opens are recorded", () => {
    vi.stubEnv("SECRETS_KEY", KEY);
    const { db, mike, send } = seed();
    send();
    const row = expertLinkRows(db).find((r) => r.person_id === mike.person_id)!;
    expect(row).toMatchObject({ kept: true, open_items: 1, last_opened: null });
    const page = openPageFor(db, mike.person_id)!;
    stopPage(db, { person_id: mike.person_id, actor_id: "nikki.parker" });
    expect(db.select().from(expert_pages).where(eq(expert_pages.page_id, page.page_id)).get()?.token_sealed).toBeNull();
  });

  it("does not count a link preview as the expert opening the link", () => {
    expect(isLinkPreview("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36")).toBe(false);
    expect(isLinkPreview("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")).toBe(false);
    for (const ua of [null, "Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5", "Slackbot-LinkExpanding 1.0", "Microsoft Office/16.0 (Windows NT 10.0; Microsoft Outlook 16.0)", "facebookexternalhit/1.1", "Googlebot/2.1"])
      expect(isLinkPreview(ua)).toBe(true);
  });
});
