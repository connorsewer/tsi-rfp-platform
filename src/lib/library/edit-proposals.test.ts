import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { contentHash } from "@/lib/retrieve/import";
import { inboxCount, inboxCountHeld } from "./inbox";
import {
  applyChange,
  changeParts,
  decideEditProposal,
  editChanges,
  editProposals,
  groupEdits,
  proposalSummary,
  runEditProposalSweep,
  type EditedAnswer,
} from "./edit-proposals";

const SUPPORT = "Our client support team answers calls 24/7 from three US sites. Every call is recorded and kept for seven years.";
const EDITED = "Our client support team answers calls from 8 a.m. to 8 p.m. Eastern from three US sites. Every call is recorded and kept for seven years.";

describe("editChanges", () => {
  it("finds a replaced phrase", () => {
    expect(editChanges(SUPPORT, EDITED)).toEqual([{ from: "24/7", to: "from 8 a.m. to 8 p.m. Eastern" }]);
  });

  it("anchors an added phrase to the words before it", () => {
    expect(editChanges("We encrypt data at rest.", "We encrypt data at rest and in transit.")).toEqual([{ from: "data at rest", to: "data at rest and in transit" }]);
  });

  it("keeps a removed phrase, and ignores case, spacing and punctuation-only changes", () => {
    expect(editChanges("We are fully compliant with every rule.", "We are compliant with every rule.")).toEqual([{ from: "fully", to: "" }]);
    expect(editChanges("We are  compliant.", "We are compliant")).toEqual([]);
  });
});

describe("punctuation", () => {
  it("keeps an added clause against its comma, and a gap between struck and new words", () => {
    expect(editChanges("We serve all tiers. We report monthly.", "We serve all tiers, reviewed each quarter. We report monthly.")).toEqual([{ from: "serve all tiers", to: "serve all tiers, reviewed each quarter" }]);
    const parts = changeParts("We deliver results.", "At least twice a year results.");
    expect(parts.find((p) => p.kind === "del")?.text.endsWith(" ")).toBe(true);
  });
});

describe("applyChange", () => {
  it("makes the change wherever the phrase reads, across line breaks, and leaves no gap when words go", () => {
    expect(applyChange("Calls are answered 24/7.\nEscalations 24/7 too.", { from: "24/7", to: "on weekdays" })).toBe("Calls are answered on weekdays.\nEscalations on weekdays too.");
    expect(applyChange("We are fully\ncompliant.", { from: "fully compliant", to: "compliant" })).toBe("We are compliant.");
    expect(applyChange("We are fully compliant.", { from: "fully", to: "" })).toBe("We are compliant.");
    expect(applyChange("Nothing to change.", { from: "24/7", to: "x" })).toBe("Nothing to change.");
    // Whole words only, and a lone plain word the entry repeats is ambiguous.
    expect(applyChange("Our data is kept at rest.", { from: "at", to: "while" })).toBe("Our data is kept while rest.");
    expect(applyChange("We will call and we will write.", { from: "will", to: "can" })).toBe("We will call and we will write.");
  });

  it("marks the change with a few words either side", () => {
    const long = `${"word ".repeat(30)}24/7 ${"more ".repeat(30)}`.trim();
    const parts = changeParts(long, applyChange(long, { from: "24/7", to: "weekdays" }));
    expect(parts.find((p) => p.kind === "del")?.text).toContain("24/7");
    expect(parts[0].text.startsWith("…")).toBe(true);
    expect(parts.at(-1)!.text.endsWith("…")).toBe(true);
  });
});

const answer = (over: Partial<EditedAnswer>): EditedAnswer => ({
  requirement_id: "q1",
  rfp_id: "r1",
  rfp_name: "RFP one",
  issuer: "Maricopa County",
  label: "3.1",
  drafted: SUPPORT,
  edited: EDITED,
  editor: "nikki.parker",
  edited_at: "2026-09-20T10:00:00Z",
  sources: ["e1"],
  ...over,
});

describe("groupEdits", () => {
  const entries = [{ content_item_id: "e1", body: SUPPORT }];

  it("groups the same change on the same entry across RFPs and counts answers, RFPs and people", () => {
    const groups = groupEdits(
      [
        answer({}),
        answer({ requirement_id: "q2", label: "3.2" }),
        answer({ requirement_id: "q3", rfp_id: "r2", rfp_name: "RFP two", editor: "maya.chen", edited_at: "2026-09-22T10:00:00Z" }),
      ],
      entries,
    );
    expect(groups).toHaveLength(1);
    const g = groups[0];
    expect(g).toMatchObject({ content_item_id: "e1", from: "24/7", answers: 3, rfps: 2, last_edit_at: "2026-09-22T10:00:00Z" });
    expect(g.people.sort()).toEqual(["maya.chen", "nikki.parker"]);
    expect(g.expires_at).toBe("2026-11-21T10:00:00.000Z");
    expect(proposalSummary(g)).toBe("Changed in 3 answers across 2 RFPs by 2 people");
  });

  it("needs more than one RFP, words the entry holds, and an entry the draft used", () => {
    expect(groupEdits([answer({}), answer({ requirement_id: "q2" })], entries)).toEqual([]);
    expect(groupEdits([answer({}), answer({ requirement_id: "q2", rfp_id: "r2" })], [{ content_item_id: "e1", body: "Different words." }])).toEqual([]);
    expect(groupEdits([answer({ sources: [] }), answer({ requirement_id: "q2", rfp_id: "r2", sources: [] })], entries)).toEqual([]);
  });

  it("leaves out a change that names the RFP's client", () => {
    const named = "Our client support team answers Maricopa County calls 24/7 from three US sites. Every call is recorded and kept for seven years.";
    expect(groupEdits([answer({ edited: named }), answer({ requirement_id: "q2", rfp_id: "r2", edited: named })], entries)).toEqual([]);
  });
});

function seed(db: Db) {
  const entry = db
    .insert(content_items)
    .values({ title: "Describe your call center hours.", content_type: "atomic_answer", content_text_or_reference: SUPPORT, content_hash: contentHash("hours", SUPPORT), origin: "responsive_export", trust_status: "approved_trusted" })
    .returning()
    .get();
  let n = 0;
  for (const [name, who] of [
    ["Maricopa County collections", "nikki.parker"],
    ["Saskatchewan Government Insurance", "maya.chen"],
  ] as const) {
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: name, line_of_business: "ARM" }).returning().get();
    const q = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: n, requirement_text: "What are your hours?", normalized_requirement: "hours", category: "operations", source_label: `2.${++n}` }).returning().get();
    const base = { rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, source_content_item_ids: [entry.content_item_id], ai_run_id: `run-${n}` };
    db.insert(response_items).values({ ...base, version: 1, response_text: SUPPORT }).run();
    db.insert(response_items).values({ ...base, version: 2, response_text: EDITED, edited_by: who, edited_at: `2026-09-2${n}T10:00:00Z` }).run();
  }
  return entry;
}

describe("the sweep and the Inbox", () => {
  it("proposes nothing before the first sweep, then the repeated edit, counted on the rail", async () => {
    const db = openDb(":memory:");
    seed(db);
    const now = new Date("2026-09-25T12:00:00Z");
    expect(editProposals(db, now)).toEqual({ proposals: [], swept_at: null });
    const r = await runEditProposalSweep(db, now);
    expect(r).toMatchObject({ compared: 2, proposals: 1, message: "Compared 2 edited answers. 1 edit made again in more than one RFP." });
    const { proposals, swept_at } = editProposals(db, now);
    expect(swept_at).toBe(now.toISOString());
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ from: "24/7", to: "from 8 a.m. to 8 p.m. Eastern", answers: 2, rfps: 2, by: ["Maya Chen", "Nikki Parker"] });
    expect(inboxCount(db, now)).toBeGreaterThanOrEqual(1);
  });

  it("lapses once nobody made the edit for the open window", async () => {
    const db = openDb(":memory:");
    seed(db);
    await runEditProposalSweep(db, new Date("2026-09-25T12:00:00Z"));
    expect(editProposals(db, new Date("2026-12-31T00:00:00Z")).proposals).toEqual([]);
  });

  it("accepting writes the entry's next version through the library edit, and sends an approved entry back to review", async () => {
    const db = openDb(":memory:");
    const entry = seed(db);
    const now = new Date("2026-09-25T12:00:00Z");
    await runEditProposalSweep(db, now);
    const [p] = editProposals(db, now).proposals;
    const r = decideEditProposal(db, { proposal_id: p.id, decision: { as: "accept" }, actor_id: "nikki.parker", now });
    expect(r.ok).toBe(true);
    const after = db.select().from(content_items).where(eq(content_items.content_item_id, entry.content_item_id)).get()!;
    expect(after.content_text_or_reference).toBe(EDITED);
    expect(after.version).toBe(entry.version + 1);
    expect(after.trust_status).toBe("review_needed");
    expect(editProposals(db, now).proposals).toEqual([]);
    expect(decideEditProposal(db, { proposal_id: p.id, decision: { as: "accept" }, actor_id: "nikki.parker", now }).ok).toBe(false);
  });

  it("dismissing keeps the entry and records why", async () => {
    const db = openDb(":memory:");
    const entry = seed(db);
    const now = new Date("2026-09-25T12:00:00Z");
    await runEditProposalSweep(db, now);
    const [p] = editProposals(db, now).proposals;
    expect(decideEditProposal(db, { proposal_id: p.id, decision: { as: "dismiss", note: "Only right for those clients" }, actor_id: "nikki.parker", now }).ok).toBe(true);
    expect(editProposals(db, now).proposals).toEqual([]);
    expect(db.select().from(content_items).where(eq(content_items.content_item_id, entry.content_item_id)).get()!.version).toBe(entry.version);
    const ev = db.select().from(workflow_events).where(eq(workflow_events.event_type, "content.candidate_dismissed")).get()!;
    expect(ev).toMatchObject({ reason: "Only right for those clients", related_object_id: entry.content_item_id });
    // A later sweep finds the same edit again; it stays dismissed.
    await runEditProposalSweep(db, now);
    expect(editProposals(db, now).proposals).toEqual([]);
  });
});

describe("the rail's Inbox count after an act", () => {
  it("hands back the held count after an act, then counts again after the response", async () => {
    const db = openDb(":memory:");
    seed(db);
    const now = new Date("2026-09-25T12:00:00Z");
    await runEditProposalSweep(db, now);
    const later: Array<() => void> = [];
    const defer = (work: () => void) => later.push(work);
    const before = inboxCountHeld(db, now, defer);
    expect(before).toMatchObject({ held: false });
    expect(before.n).toBeGreaterThanOrEqual(1);
    const [p] = editProposals(db, now).proposals;
    expect(decideEditProposal(db, { proposal_id: p.id, decision: { as: "dismiss" }, actor_id: "former.writer", now }).ok).toBe(true);
    expect(inboxCountHeld(db, now, defer)).toEqual({ n: before.n, held: true });
    expect(inboxCountHeld(db, now, defer)).toEqual({ n: before.n, held: true });
    expect(later).toHaveLength(1);
    later[0]!();
    expect(inboxCountHeld(db, now, defer)).toEqual({ n: before.n - 1, held: false });
  });

  it("counts at once without defer, and on a new day", async () => {
    const db = openDb(":memory:");
    seed(db);
    const now = new Date("2026-09-25T12:00:00Z");
    await runEditProposalSweep(db, now);
    const n = inboxCount(db, now);
    const [p] = editProposals(db, now).proposals;
    decideEditProposal(db, { proposal_id: p.id, decision: { as: "dismiss" }, actor_id: "former.writer", now });
    expect(inboxCount(db, now)).toBe(n - 1);
    const never = () => expect.unreachable("a new day counts at once");
    expect(inboxCountHeld(db, new Date("2026-09-26T12:00:00Z"), never).held).toBe(false);
  });
});
