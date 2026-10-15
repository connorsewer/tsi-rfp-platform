import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { TRUST_STATUS } from "@/lib/domain/enums";
import { content_items, people, review_requests, rfp_opportunities, sme_questions, tasks } from "@/lib/domain/schema";
import { libraryInsights, TOPIC_LIMIT, TRUST_GROUPS } from "./library";
import { functionFor, teamInsights } from "./team";

const NOW = new Date("2026-09-23T12:00:00Z");
let n = 0;

function item(db: Db, trust: (typeof TRUST_STATUS)[number], topics: string[], extra: Partial<typeof content_items.$inferInsert> = {}) {
  n++;
  db.insert(content_items)
    .values({ title: `Item ${n}`, content_type: "atomic_answer", content_text_or_reference: "x", content_hash: `h${n}`, trust_status: trust, domain_tags: topics, origin: "library_doc", ...extra })
    .run();
}

describe("TRUST_GROUPS", () => {
  it("places every trust status in exactly one group", () => {
    const all = TRUST_GROUPS.flatMap((g) => g.statuses as readonly string[]);
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual([...TRUST_STATUS].sort());
  });
});

describe("libraryInsights", () => {
  it("counts trust by topic, counts multi-topic items under each, and folds the tail", () => {
    const db = openDb(":memory:");
    item(db, "approved_trusted", ["information_security", "compliance"]);
    item(db, "review_needed", ["information_security"]);
    item(db, "imported_unreviewed", []);
    item(db, "stale", ["information_security"]);
    for (let i = 0; i < TOPIC_LIMIT + 2; i++) item(db, "imported_unreviewed", [`topic_${i}`]);
    const r = libraryInsights(db, NOW);
    const sec = r.topics.find((t) => t.topic === "information_security")!;
    expect(sec).toMatchObject({ total: 3, counts: { approved: 1, review: 1, unreviewed: 0, retired: 1 } });
    expect(r.topics).toHaveLength(TOPIC_LIMIT + 1);
    expect(r.topics.at(-1)?.topic).toBe("_other");
    expect(r.topics.reduce((a, t) => a + t.total, 0)).toBe(2 + 1 + 1 + 1 + TOPIC_LIMIT + 2);
  });

  it("buckets approved items' review dates into overdue and the next six months", () => {
    const db = openDb(":memory:");
    item(db, "approved_trusted", [], { next_review_due_at: "2026-09-01T00:00:00Z" });
    item(db, "approved_trusted", [], { next_review_due_at: "2026-09-30T00:00:00Z" });
    item(db, "approved_with_conditions", [], { next_review_due_at: "2026-10-15T00:00:00Z" });
    item(db, "approved_trusted", [], { next_review_due_at: "2027-06-01T00:00:00Z" }); // past the window
    item(db, "review_needed", [], { next_review_due_at: "2026-09-01T00:00:00Z" }); // not approved: not counted
    const r = libraryInsights(db, NOW);
    expect(r.due.map((m) => [m.label, m.count])).toEqual([
      ["Overdue", 1],
      ["Sep", 1],
      ["Oct", 1],
      ["Nov", 0],
      ["Dec", 0],
      ["Jan", 0],
      ["Feb", 0],
    ]);
    expect(r.overdue).toBe(1);
  });

  it("lists the most used answers first and skips unused ones", () => {
    const db = openDb(":memory:");
    item(db, "approved_trusted", ["compliance"], { usage_count: 5 });
    item(db, "approved_trusted", [], { usage_count: 40 });
    item(db, "approved_trusted", [], { usage_count: 0 });
    const r = libraryInsights(db, NOW);
    expect(r.most_used.map((u) => u.usage_count)).toEqual([40, 5]);
    expect(r.most_used[1]).toMatchObject({ topic: "compliance", signal: { won: 0, lost: 0, reuse: 0, rework: 0 } });
  });

  it("counts reviewed entries the way Today's top-100 review does, and those checked since Monday (B6)", () => {
    const db = openDb(":memory:");
    // NOW is Wednesday Sep 23; Monday Sep 21 starts at 05:00Z in Chicago.
    item(db, "approved_trusted", [], { last_reviewed_at: "2026-09-21T15:00:00.000Z" });
    item(db, "reference_only", [], { last_reviewed_at: "2026-09-21T03:00:00.000Z" });
    item(db, "approved_with_conditions", []);
    item(db, "imported_unreviewed", []);
    item(db, "review_needed", [], { last_reviewed_at: "2026-09-22T15:00:00.000Z" });
    item(db, "archived", [], { last_reviewed_at: "2026-09-22T15:00:00.000Z" });
    expect(libraryInsights(db, NOW).reviewed).toEqual({ done: 3, total: 5, this_week: 1 });
  });
});

describe("teamInsights", () => {
  it("names a function from a subject or a role when no department is on record", () => {
    expect(functionFor("information_security")).toBe("InfoSec");
    expect(functionFor("sme_pricing")).toBe("Finance");
    expect(functionFor("rfp_lead")).toBe("Proposal team");
    expect(functionFor("client_services")).toBe("Client services");
    expect(functionFor(null)).toBe("Unassigned");
  });

  it("groups open work by department first, then role or subject, and measures SME replies", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "R", issuer_name: "I" }).returning().get();
    const [dani, fred] = db
      .insert(people)
      .values([
        { name: "Dani Smathers", department: "InfoSec" },
        { name: "Fred Gonzalez", department: "Finance" },
      ])
      .returning()
      .all();
    const task = (owner_role: string, due: string, status: "not_started" | "complete" = "not_started", owner_id?: string) =>
      db.insert(tasks).values({ rfp_id: rfp.rfp_id, task_type: "t", title: "t", owner_role, owner_id, start_at: "2026-09-01T00:00:00Z", due_at: due, status }).run();
    task("rfp_lead", "2026-09-20T00:00:00Z"); // overdue
    task("proposal_writer", "2026-10-20T00:00:00Z");
    task("sme_pricing", "2026-10-20T00:00:00Z", "not_started", fred.person_id);
    task("rfp_lead", "2026-09-01T00:00:00Z", "complete"); // done: not counted

    const q = (status: "awaiting_response" | "answered", person: string | null, domain: string, sent: string, answered?: string) =>
      db
        .insert(sme_questions)
        .values({ rfp_id: rfp.rfp_id, domain, sme_person_id: person, subject: "s", body: "b", status, dispatch_approved_at: sent, answered_at: answered })
        .run();
    q("awaiting_response", dani.person_id, "information_security", "2026-09-18T12:00:00Z");
    q("answered", dani.person_id, "information_security", "2026-09-01T00:00:00Z", "2026-09-03T00:00:00Z");
    q("answered", dani.person_id, "information_security", "2026-09-05T00:00:00Z", "2026-09-06T00:00:00Z");
    q("answered", null, "legal", "2026-09-01T00:00:00Z", "2026-09-06T00:00:00Z");

    const review = (status: "open" | "completed", expires: string, i: number) =>
      db
        .insert(review_requests)
        .values({ token_hash: `t${i}`, target_type: "response_item", target_id: "x", reviewer_person_id: fred.person_id, requested_by: "nikki.parker", expires_at: expires, status })
        .run();
    review("open", "2026-10-01T00:00:00Z", 1);
    review("open", "2026-09-01T00:00:00Z", 2); // expired
    review("completed", "2026-10-01T00:00:00Z", 3);

    const r = teamInsights(db, NOW);
    expect(r).toMatchObject({ open_tasks: 3, overdue_tasks: 1, sme_waiting: 1, oldest_wait_days: 5, reviews_waiting: 1, answered: 3 });
    expect(r.work).toEqual([
      { fn: "Finance", people: ["Fred Gonzalez"], counts: { tasks: 1, sme: 0, reviews: 1 }, total: 2 },
      { fn: "Proposal team", people: [], counts: { tasks: 2, sme: 0, reviews: 0 }, total: 2 },
      { fn: "InfoSec", people: ["Dani Smathers"], counts: { tasks: 0, sme: 1, reviews: 0 }, total: 1 },
    ]);
    expect(r.replies).toEqual([
      { fn: "Legal", median_days: 5, answered: 1 },
      { fn: "InfoSec", median_days: 1.5, answered: 2 },
    ]);
    expect(r.reply_median_days).toBe(2);
  });
});
