import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { ai_runs, content_item_versions, content_items, people, practice_rfps, requirements, response_items, rfp_opportunities, sme_questions, submission_receipts, workflow_events } from "@/lib/domain/schema";
import { ensureFts, reindexAll } from "@/lib/retrieve/fts";
import { contentHash } from "@/lib/retrieve/import";
import { railCounts } from "@/lib/shell/counts";
import { judgePromptHash } from "@/lib/ai-gateway/judge";
import type { JudgeResult } from "@/lib/ai-gateway/contracts";
import { approvalsAwaitingReceipt, approvedCandidate, decideCandidate, issuerNamedIn, asShown, libraryInbox, openClaimFlags, readInboxMatches, type InboxJudge } from "./inbox";
import { libraryStamp } from "./fingerprint";
import { setRefreshScheduler, type Step } from "./held-matches";
import { promoteContentItem } from "@/lib/domain/trust";
import { teamViewer } from "@/lib/today/viewer";
import { DEFAULT_CERTIFICATIONS } from "@/lib/governance/certifications";

/** The shipped Facts set: HITRUST not held, ISO 27001 aligned. */
const D = DEFAULT_CERTIFICATIONS;

/** A Jev stand-in that stores its read the way the real adapter does, so the Inbox finds it. */
function storingJudge(db: Db, p: number, calls: { n: number }): InboxJudge {
  return async (state, questions): Promise<JudgeResult> => {
    calls.n++;
    const answers = questions.map((q) => ({ kind: "noul" as const, id: q.id, probability: p }));
    db.insert(ai_runs)
      .values({ correlation_id: "c", task_id: "JUDGE", task_version: "1", kind: "judge", provider: "openai", model_id: "jev", judge_adapter: "typesafe", prompt_hash: judgePromptHash(state, questions), schema_version: "1", status: "ok", output: { answers } })
      .run();
    return { adapter: "typesafe", calibrated: true, ai_run_id: "r", usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 1 }, answers };
  };
}

const MFA = "TSI requires multi-factor authentication for every workforce login, including remote access, privileged accounts and all client-facing systems, using an authenticator app or hardware key.";
// Same answer, with a newer detail: reads as the entry's next version.
const MFA_NEWER =
  "TSI requires multi-factor authentication for every workforce login, including remote access, privileged accounts and all client-facing systems, using phishing-resistant FIDO2 hardware keys since January 2026.";
const DR = "TSI tests disaster recovery twice a year with a full failover to the secondary data center in Kansas City, and restores critical systems within four hours.";

function seed(db: Db) {
  const entry = db
    .insert(content_items)
    .values({ title: "Do you require multi-factor authentication?", content_type: "atomic_answer", content_text_or_reference: MFA, content_hash: contentHash("mfa", MFA), origin: "responsive_export", trust_status: "approved_trusted", domain_tags: ["information_security"] })
    .returning()
    .get();
  ensureFts(db);
  reindexAll(db);
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Maricopa County collections", issuer_name: "Maricopa County", line_of_business: "ARM" }).returning().get();
  const q = (i: number, text: string) =>
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "security", source_label: `3.${i + 1}` }).returning().get();
  const answer = (req: { requirement_id: string }, text: string, extra: Partial<typeof response_items.$inferInsert> = {}) =>
    db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: text, status: "approved", owner_approved_by: "nikki.parker", owner_approved_at: "2026-09-20T15:00:00Z", source_content_item_ids: [entry.content_item_id], ...extra }).returning().get();

  const qCopy = q(0, "Describe your multi-factor authentication.");
  const qNewer = q(1, "Do you enforce multi-factor authentication for remote access?");
  const qDr = q(2, "How often do you test disaster recovery?");
  const qDraft = q(3, "Describe your onboarding.");
  const qSme = q(4, "Where is your secondary data center?");
  const copy = answer(qCopy, MFA);
  const newer = answer(qNewer, MFA_NEWER);
  const dr = answer(qDr, `${DR} [0b6f1c2e-6a57-4c1e-9d1b-7d3f5f0e2a11] Maricopa County data is included in every test.`, { source_content_item_ids: [] });
  // An older approved version doesn't count once a newer draft replaces it.
  answer(qDraft, "Old onboarding answer that was approved once.", { version: 1 });
  answer(qDraft, "New onboarding draft.", { version: 2, status: "drafted" });
  const sme = db.insert(people).values({ name: "Dana Whitfield" }).returning().get();
  const smeQ = db
    .insert(sme_questions)
    .values({ rfp_id: rfp.rfp_id, requirement_id: qSme.requirement_id, domain: "information_security", sme_person_id: sme.person_id, subject: "Secondary site", body: "Where?", status: "answered", answer_text: "Our secondary data center is in Kansas City, Missouri, 180 miles from the primary site.", answered_at: "2026-09-21T10:00:00Z" })
    .returning()
    .get();
  // An expert answer whose question already has an approved answer is not offered twice.
  db.insert(sme_questions).values({ rfp_id: rfp.rfp_id, requirement_id: qDr.requirement_id, domain: "information_security", subject: "DR", body: "How often?", status: "answered", answer_text: "Twice a year." }).run();
  // D-566: approved answers are offered once the package they went out in is recorded.
  ship(db, rfp.rfp_id, [copy.response_item_id, newer.response_item_id, dr.response_item_id]);
  return { entry, rfp, copy, newer, dr, smeQ };
}

function ship(db: Db, rfp_id: string, ids: string[]) {
  db.insert(submission_receipts).values({ rfp_id, submitted_at: "2026-09-22T12:00:00.000Z", submission_method: "portal", submitted_by: "nikki.parker", confirmation_type: "portal_screen", evidence_references: [], shipped_response_item_ids: ids, delivery_status: "submitted" }).run();
}

describe("issuerNamedIn", () => {
  it("finds a distinctive word of the issuer's name, not the generic ones", () => {
    expect(issuerNamedIn("Maricopa County", "Maricopa data is kept apart.")).toBe("Maricopa County");
    expect(issuerNamedIn("Maricopa County", "Each county we serve gets a dedicated team.")).toBeNull();
    expect(issuerNamedIn("SGI", "SGI accounts are reported monthly.")).toBe("SGI");
  });
});

describe("libraryInbox", () => {
  it("offers approved and expert answers: copies stay out, close ones revise their entry, the rest are new", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const inbox = libraryInbox(db);
    expect(inbox.in_library).toBe(1);
    const byId = new Map(inbox.open.map((c) => [c.id, c]));
    expect(inbox.open).toHaveLength(3);

    const newer = byId.get(`response_item:${s.newer.response_item_id}`)!;
    expect(newer.kind).toBe("revise");
    expect(newer.match?.content_item_id).toBe(s.entry.content_item_id);
    expect(asShown(newer).parts?.some((p) => p.kind === "add" && p.text.includes("FIDO2"))).toBe(true);
    expect(newer.by).toBe("Nikki Parker");

    const dr = byId.get(`response_item:${s.dr.response_item_id}`)!;
    expect(dr.kind).toBe("create");
    expect(dr.names_client).toBe("Maricopa County");
    expect(dr.text).toBe(`${DR} Maricopa County data is included in every test.`);

    const sme = byId.get(`sme_question:${s.smeQ.sme_question_id}`)!;
    expect(sme).toMatchObject({ source: "sme_answer", by: "Dana Whitfield", label: "3.5", kind: "create" });
    expect(railCounts(db, teamViewer()).inbox).toBe(3);
  });

  it("D-566: an answer approved while the bid is drafted waits for the receipt, and the page says so", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    expect(approvalsAwaitingReceipt(db)).toEqual([]);
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Pima County collections", issuer_name: "Pima County", line_of_business: "ARM" }).returning().get();
    const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "Describe your call center hours.", normalized_requirement: "describe your call center hours.", category: "service" }).returning().get();
    const hours = db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: "Agents answer calls from eight in the morning to eight at night, Monday through Saturday, all year.", status: "approved", owner_approved_by: "nikki.parker", owner_approved_at: "2026-09-24T15:00:00Z" }).returning().get();
    const id = `response_item:${hours.response_item_id}`;
    expect(libraryInbox(db).open.some((c) => c.id === id)).toBe(false);
    expect(approvalsAwaitingReceipt(db)).toMatchObject([{ rfp_id: rfp.rfp_id, approved: 1, receipt_next: false }]);
    // D-613: only the current version's approval counts. A newer draft over it leaves nothing approved to wait.
    const redraft = db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, version: 2, response_text: "Agents answer calls all day.", status: "drafted" }).returning().get();
    expect(approvalsAwaitingReceipt(db)).toEqual([]);
    db.delete(response_items).where(eq(response_items.response_item_id, redraft.response_item_id)).run();
    ship(db, rfp.rfp_id, [hours.response_item_id]);
    expect(libraryInbox(db).open.some((c) => c.id === id)).toBe(true);
    expect(approvalsAwaitingReceipt(db)).toEqual([]);
    // An expert's answer is not a drafting approval: it is still offered without a receipt.
    expect(libraryInbox(db).open.some((c) => c.id === `sme_question:${s.smeQ.sme_question_id}`)).toBe(true);
  });

  it("D-581: names the bid whose receipt is Today's next step, latest due first, and keeps every waiting bid for the line", () => {
    const db = openDb(":memory:");
    seed(db);
    const now = new Date("2026-10-10T12:00:00Z");
    const bid = (name: string, due: string | null, approved: boolean, lifecycle_state = "drafting") => {
      const rfp = db.insert(rfp_opportunities).values({ rfp_name: `${name} RFP 7-01`, issuer_name: name, line_of_business: "ARM", submission_deadline: due, lifecycle_state } as never).returning().get();
      const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "Describe your hours.", normalized_requirement: "describe your hours.", category: "service" }).returning().get();
      const a = db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: "Agents answer calls six days a week.", status: approved ? "approved" : "drafted" }).returning().get();
      return { rfp, a };
    };
    const later = bid("Brookfield Water", "2026-10-01T17:00:00Z", true);
    const sooner = bid("Ashgrove Transit", "2026-09-28T17:00:00Z", true);
    const ahead = bid("Cedar Ridge Power", "2026-11-20T17:00:00Z", true);
    bid("Dunmore Library", "2026-09-01T17:00:00Z", false);
    // Passed on, and with no deadline: neither went out, so neither is ever named.
    const passed = bid("Elmhurst Gas", "2026-09-15T17:00:00Z", true, "no_pursue_closed");
    const undated = bid("Fairview Rail", null, true);
    const waiting = approvalsAwaitingReceipt(db, now);
    const next = (w: typeof waiting) => w.filter((b) => b.receipt_next).map((b) => b.rfp_id);
    expect(next(waiting)).toEqual([later.rfp.rfp_id, sooner.rfp.rfp_id]);
    // The line over a list still counts a bid before its deadline, and the others.
    expect(waiting.map((w) => w.rfp_id)).toEqual(expect.arrayContaining([ahead.rfp.rfp_id, passed.rfp.rfp_id, undated.rfp.rfp_id]));
    ship(db, later.rfp.rfp_id, [later.a.response_item_id]);
    expect(next(approvalsAwaitingReceipt(db, now))).toEqual([sooner.rfp.rfp_id]);
  });

  it("D-566: a version made after the receipt does not hide the version that was sent", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const id = `response_item:${s.dr.response_item_id}`;
    expect(libraryInbox(db).open.some((c) => c.id === id)).toBe(true);
    db.insert(response_items).values({ rfp_id: s.rfp.rfp_id, requirement_id: s.dr.requirement_id, response_text: "A newer draft for the debrief.", status: "drafted", version: 2 }).run();
    expect(libraryInbox(db).open.some((c) => c.id === id)).toBe(true);
  });

  it("D-233: offers an answer's words without the graphics placed in it", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const figure = "[[figure:5ae3e2da-44e2-4e88-a4b7-a3f6bddde86f]]";
    db.update(response_items).set({ response_text: `${DR}\n\n${figure}\n\nMaricopa County data is included in every test.` }).where(eq(response_items.response_item_id, s.dr.response_item_id)).run();
    const dr = libraryInbox(db).open.find((c) => c.id === `response_item:${s.dr.response_item_id}`)!;
    expect(dr.text).not.toContain("[[figure:");
    expect(dr.text).toBe(`${DR}\n\nMaricopa County data is included in every test.`);
  });

  it("D-132: never offers a practice RFP's approved or expert answers", () => {
    const db = openDb(":memory:");
    seed(db);
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Practice: City of Fairview", issuer_name: "City of Fairview (practice)", line_of_business: "ARM" }).returning().get();
    db.insert(practice_rfps).values({ rfp_id: rfp.rfp_id, actor_id: "nikki.parker" }).run();
    const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "Describe your call center hours.", normalized_requirement: "describe your call center hours.", category: "service" }).returning().get();
    const req2 = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 1, requirement_text: "Which languages do agents speak?", normalized_requirement: "which languages do agents speak?", category: "service" }).returning().get();
    const practiced = db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: "Agents answer calls from eight in the morning to eight at night, Monday through Saturday, all year.", status: "approved", owner_approved_by: "nikki.parker", owner_approved_at: "2026-09-24T15:00:00Z" }).returning().get();
    ship(db, rfp.rfp_id, [practiced.response_item_id]);
    db.insert(sme_questions).values({ rfp_id: rfp.rfp_id, requirement_id: req2.requirement_id, domain: "operations", subject: "Languages", body: "Which?", status: "answered", answer_text: "Our agents speak English, Spanish and Vietnamese across every shift.", answered_at: "2026-09-24T10:00:00Z" }).run();
    const inbox = libraryInbox(db);
    expect(inbox.open).toHaveLength(3);
    expect(inbox.open.some((c) => c.rfp_id === rfp.rfp_id)).toBe(false);
  });

  it("adds, updates and dismisses, each under the person, and never raises trust", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const ids = libraryInbox(db).open.map((c) => c.id);

    // Update the close entry: its next version, back to review.
    const up = decideCandidate(db, { candidate_id: `response_item:${s.newer.response_item_id}`, decision: { as: "update" }, actor_id: "nikki.parker" });
    expect(up.ok).toBe(true);
    const entry = db.select().from(content_items).where(eq(content_items.content_item_id, s.entry.content_item_id)).get()!;
    expect(entry.content_text_or_reference).toBe(MFA_NEWER);
    expect(entry.version).toBe(2);
    expect(entry.trust_status).toBe("review_needed");
    const v2 = db.select().from(content_item_versions).where(eq(content_item_versions.content_item_id, entry.content_item_id)).all().find((v) => v.version === 2)!;
    expect(v2.related_object_id).toBe(s.newer.response_item_id);
    expect(v2.note).toContain("3.2");

    // Add as new, with the client's name edited out.
    const added = decideCandidate(db, { candidate_id: `response_item:${s.dr.response_item_id}`, decision: { as: "new" }, actor_id: "nikki.parker", text: DR, title: "Disaster recovery testing" });
    expect(added.ok).toBe(true);
    const created = db.select().from(content_items).where(eq(content_items.content_item_id, added.ok ? added.content_item_id! : "")).get()!;
    expect(created).toMatchObject({ title: "Disaster recovery testing", content_text_or_reference: DR, origin: "rfp_answer", origin_ref: s.dr.response_item_id, trust_status: "imported_unreviewed", line_of_business_tags: ["ARM"] });

    // Dismiss.
    expect(decideCandidate(db, { candidate_id: `sme_question:${s.smeQ.sme_question_id}`, decision: { as: "dismiss" }, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "content.candidate_dismissed")).all()).toHaveLength(1);

    expect(libraryInbox(db).open.filter((c) => ids.includes(c.id))).toEqual([]);
    expect(decideCandidate(db, { candidate_id: ids[0], decision: { as: "dismiss" }, actor_id: "nikki.parker" }).ok).toBe(false);
  });

  it("Jev's read settles the close matches word overlap can't, once, and a dismissal keeps its reason", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const id = `response_item:${s.newer.response_item_id}`;
    const before = libraryInbox(db);
    expect(before.unread).toBe(1);
    expect(before.open.find((c) => c.id === id)).toMatchObject({ kind: "revise", match: { same: null } });

    // A different answer: it goes in as new, with the close entry still named.
    const calls = { n: 0 };
    expect(await readInboxMatches(db, storingJudge(db, 0.2, calls), "c")).toEqual({ read: 1, failed: 0, left: 0 });
    const after = libraryInbox(db);
    expect(after.unread).toBe(0);
    expect(after.open.find((c) => c.id === id)).toMatchObject({ kind: "create", match: { content_item_id: s.entry.content_item_id, same: 0.2 } });
    expect(asShown(after.open.find((c) => c.id === id)!).parts).toBeNull();
    // Read once: nothing is left to read.
    await readInboxMatches(db, storingJudge(db, 0.2, calls), "c");
    expect(calls.n).toBe(1);

    const why = "Written for this client only";
    expect(decideCandidate(db, { candidate_id: id, decision: { as: "dismiss", note: why }, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "content.candidate_dismissed")).get()?.reason).toBe(why);
  });

  it("the same answer stays an update", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    await readInboxMatches(db, storingJudge(db, 0.95, { n: 0 }), "c");
    expect(libraryInbox(db).open.find((c) => c.id === `response_item:${s.newer.response_item_id}`)).toMatchObject({ kind: "revise", match: { same: 0.95 } });
  });

  it("shows the claims an answer was approved over, and one press adds it with the claims on the record (D-621)", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const text = "TSI has 10,000 employees and is HITRUST certified across every site we operate in the United States.";
    const red = { kind: "number_check" as const, verdict: "red" as const, claim_text: "TSI has 10,000 employees", detail: '"10,000" is not what the registry says for Company headcount: registry says 4,900.' };
    db.update(response_items).set({ response_text: text, governance_flags: [red] }).where(eq(response_items.response_item_id, s.dr.response_item_id)).run();
    const c = libraryInbox(db).open.find((x) => x.id === `response_item:${s.dr.response_item_id}`)!;
    expect(c.flags.map((f) => f.verdict).sort()).toEqual(["blocked", "red"]);

    // D-545: a flag never stops the add. The person read it on the card; the event records what they added over.
    const added = decideCandidate(db, { candidate_id: c.id, decision: { as: "new" }, actor_id: "nikki.parker" });
    expect(added.ok).toBe(true);
    const made = db.select().from(workflow_events).where(eq(workflow_events.event_type, "content.created")).all().find((e) => (e.metadata as { candidate?: string }).candidate === c.id);
    expect((made?.metadata as { vouched?: string[] }).vouched).toEqual(expect.arrayContaining(['"10,000"', expect.stringContaining("HITRUST")]));

    // Edited words that drop the claims carry none on the record.
    const fixed = "TSI has 4,900 employees across every site we operate in the United States.";
    expect(openClaimFlags(fixed, [red], D)).toEqual([]);
  });

  it("a library change leaves a page the matches it holds and the pass catches them up; a recheck is no change", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const steps: Step[] = [];
    const restore = setRefreshScheduler((step) => steps.push(step));
    try {
      const newerId = `response_item:${s.newer.response_item_id}`;
      expect(libraryInbox(db).open.find((c) => c.id === newerId)?.match?.version).toBe(1);

      // Sent unchanged on an RFP: the entry's recheck changes nothing a match reads.
      const stamp = libraryStamp(db);
      promoteContentItem(db, { content_item_id: s.entry.content_item_id, to: "approved_trusted", actor_id: "nikki.parker", note: "Sent unchanged." });
      expect(libraryStamp(db)).toBe(stamp);

      // New words on the entry: the page reads the held match and counts at once; the pass works it out again.
      db.update(content_items).set({ content_text_or_reference: MFA_NEWER, version: 2 }).where(eq(content_items.content_item_id, s.entry.content_item_id)).run();
      expect(libraryStamp(db)).not.toBe(stamp);
      expect(libraryInbox(db).open.find((c) => c.id === newerId)?.match?.version).toBe(1);
      // The answer that was word for word in the library no longer is, so it is offered at once, not after the pass.
      expect(railCounts(db, teamViewer()).inbox).toBe(4);
      expect(steps).toHaveLength(1);
      // The carry into the library acts with no person looking, so it reads the entry as it is now.
      expect(approvedCandidate(db, s.newer.response_item_id)?.match?.version).toBe(2);
      while (steps.length) steps.shift()!();
      // Word for word now: the answer is in the library and the Inbox no longer offers it, and the rail counts the
      // same as the page without waiting for another event.
      const page = libraryInbox(db);
      expect(page.open.find((c) => c.id === newerId)).toBeUndefined();
      expect(railCounts(db, teamViewer()).inbox).toBe(page.open.length);

      // An expert's hold keeps the entry out of a search, so it moves the stamp.
      const before = libraryStamp(db);
      db.update(content_items).set({ metadata: { expert_hold: { by: "expert" } } }).where(eq(content_items.content_item_id, s.entry.content_item_id)).run();
      expect(libraryStamp(db)).not.toBe(before);
    } finally {
      setRefreshScheduler(restore);
    }
  });
});

