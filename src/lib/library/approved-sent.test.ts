import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterAll, describe, expect, it, vi } from "vitest";
import { policy } from "@/config/policy";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { asSentCondition } from "./add-trust";
import { approveSentProposal, approvedSentLines } from "./approved-sent";
import { undoBulkChange } from "./bulk";
import { setRefreshScheduler, type Step } from "./held-matches";
import { libraryInbox } from "./inbox";
import { addSubmittedProposal } from "./proposal-upload";

const LICENSES =
  "TSI maintains collection agency licenses and registrations in every state that requires them, tracked by a dedicated licensing team that renews each one before it lapses and reports status to compliance every month.";
const SECURITY =
  "Client data is encrypted at rest and in transit, access is granted by role and reviewed every quarter, and the security team monitors the environment around the clock with alerts routed to an on call analyst.";
const SECURITY_NOW =
  "Client data is encrypted at rest and in transit, access is granted by role and reviewed every quarter, and since this spring a managed detection partner watches the environment with alerts sent to our own analysts within minutes.";
const NEW_ANSWER =
  "Our hospital billing pods pair a certified coder with two patient advocates, so each family hears from the same three people from the first statement to the final payment plan.";
const PRICE = "The fee is 18 percent of every dollar recovered, billed monthly in arrears.";

const p = (text: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

async function proposal(body: string[], saved = "2026-10-02T15:00:00Z"): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`);
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${body.join("")}</w:body></w:document>`);
  zip.file("docProps/core.xml", `<?xml version="1.0"?><cp:coreProperties xmlns:cp="c" xmlns:dcterms="d"><dcterms:modified>${saved}</dcterms:modified></cp:coreProperties>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

const RESPONSE = [
  p("SECTION 2 – COMPANY", "Heading1"),
  p("Describe your licensing.", "TSIQuestionNumber"),
  p(LICENSES),
  p("Describe your security controls.", "TSIQuestionNumber"),
  p(SECURITY_NOW),
  p("Describe your hospital billing team.", "TSIQuestionNumber"),
  p(NEW_ANSWER),
  p("SECTION 3 – PRICING", "Heading1"),
  p("State your contingency fee.", "TSIQuestionNumber"),
  p(PRICE),
];

function entry(db: Db, title: string, body: string, updated = "2026-03-01") {
  return db
    .insert(S.content_items)
    .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: `h-${title}`, origin: "responsive_export", origin_ref: `R-${title}`, metadata: { responsive_updated: updated } })
    .returning()
    .get();
}

function library() {
  const db = openDb(":memory:");
  const lic = entry(db, "Licenses", LICENSES);
  const sec = entry(db, "Security", SECURITY);
  return { db, lic, sec };
}

const HITRUST = "TSI is HITRUST certified and reviews every control each year with an outside assessor, so clients see the same report their auditors ask for.";

const NOW = new Date("2026-11-04T20:00:00Z");
const store = fs.mkdtempSync(path.join(os.tmpdir(), "approved-sent-"));
afterAll(() => fs.rmSync(store, { recursive: true, force: true }));
const add = async (db: Db, buffer: Buffer, extra: { buyer?: string; sent_on?: string | null; approved_before_sent?: boolean } = {}) =>
  addSubmittedProposal(db, { file_name: "TSI Response to Denver Health.docx", buffer, buyer: "Denver Health", sent_on: "2026-11-04", actor_id: "connor.laughlin", storeDir: store, approved_before_sent: true, ...extra }, NOW);
const row = (db: Db, id: string) => db.select().from(S.content_items).all().find((e) => e.content_item_id === id)!;
const CONDITION = asSentCondition("Denver Health", "Nov 4, 2026");

describe("a proposal TSI approved before it was sent (D-380)", () => {
  it("approves new answers, newer wordings and same-words entries under the person's name, with the condition", async () => {
    const { db, lic, sec } = library();
    const r = await add(db, await proposal(RESPONSE));
    if (!r.ok) throw new Error(r.message);
    expect(r.approved).toMatchObject({ approved: 3, existing_approved: 1, existing_already: 0, held: [], waiting: 0 });
    expect(r.message).toBe("3 answers found in the proposal to Denver Health.");
    expect(r.lines).toEqual(["2 answers approved under your name as sent on Nov 4, 2026", "1 existing answer approved now"]);

    // The same words: the entry itself is approved, its words unchanged.
    expect(row(db, lic.content_item_id)).toMatchObject({ trust_status: "approved_with_conditions", content_text_or_reference: LICENSES });
    // The newer wording, matched only in the middle band with no fact checker read: its own entry,
    // approved, and the older entry is not overwritten.
    expect(row(db, sec.content_item_id)).toMatchObject({ content_text_or_reference: SECURITY });
    expect(db.select().from(S.content_items).all().find((e) => e.content_text_or_reference === SECURITY_NOW)?.trust_status).toBe("approved_with_conditions");
    // The new answer: a new entry, approved.
    const made = db.select().from(S.content_items).all().find((e) => e.content_text_or_reference === NEW_ANSWER)!;
    expect(made.trust_status).toBe("approved_with_conditions");
    // Each approval is the person's, on the ledger, with the condition.
    const ledger = db.select().from(S.verification_ledger).all();
    expect(ledger).toHaveLength(3);
    expect(ledger.every((l) => l.actor_id === "connor.laughlin" && (l.note ?? "").includes(CONDITION))).toBe(true);
    // Nothing waits in From RFPs, and pricing stayed out.
    expect(libraryInbox(db).open.filter((c) => c.bid)).toEqual([]);
    expect(db.select().from(S.content_items).all().some((e) => e.content_text_or_reference.includes("18 percent"))).toBe(false);
  });

  it("reads each piece against the library as the pieces before it left it, so two near answers make one entry", async () => {
    const { db } = library();
    // The library's background pass is held, as on the server while the upload runs.
    const steps: Step[] = [];
    const restore = setRefreshScheduler((step) => steps.push(step));
    try {
      // The Inbox has read both pieces before the upload is approved.
      const NEAR = `${NEW_ANSWER} Every time.`;
      const r0 = await add(db, await proposal([p("Describe your hospital billing team.", "TSIQuestionNumber"), p(NEW_ANSWER), p("Who works on hospital accounts?", "TSIQuestionNumber"), p(NEAR)]), { approved_before_sent: false });
      if (!r0.ok) throw new Error(r0.message);
      expect(libraryInbox(db).open.filter((c) => c.bid)).toHaveLength(2);
      const pieces = db.select().from(S.shipped_answers).all().map((x) => x.shipped_answer_id);
      approveSentProposal(db, { bid_key: db.select().from(S.shipped_answers).get()!.bid_key, piece_ids: pieces, buyer: "Denver Health", sent_on: "2026-11-04", actor_id: "connor.laughlin" });
      const made = db.select().from(S.content_items).all().filter((e) => e.content_text_or_reference.startsWith(NEW_ANSWER.slice(0, 40)));
      expect(made).toHaveLength(1);
    } finally {
      setRefreshScheduler(restore);
    }
  });

  it("leaves an entry the checks flag for its own page, and a question naming the buyer in From RFPs", async () => {
    const { db } = library();
    const hit = entry(db, "HITRUST", HITRUST);
    const r = await add(db, await proposal([p("Describe your certifications.", "TSIQuestionNumber"), p(HITRUST), p("Why Denver Health should choose TSI.", "TSIQuestionNumber"), p(NEW_ANSWER)]));
    if (!r.ok) throw new Error(r.message);
    expect(r.approved!.held.map((h) => h.id)).toEqual([hit.content_item_id]);
    expect(row(db, hit.content_item_id).trust_status).not.toMatch(/^approved/);
    expect(r.approved).toMatchObject({ approved: 0, waiting: 1 });
    expect(libraryInbox(db).open.filter((c) => c.bid).map((c) => c.question)).toEqual(["Why Denver Health should choose TSI."]);
    expect(r.approved!.held[0].why).toMatch(/^certifications check: ".*" is not confirmed$/);
    expect(r.lines).toContain("1 entry not approved, because the checks flagged it");
    expect(r.lines).toContain("1 answer waits in From RFPs for a person");
  });

  it("keeps an approval already given, and Undo takes back every approval it made", async () => {
    const { db, lic } = library();
    db.update(S.content_items).set({ trust_status: "approved_trusted" }).run();
    const r = await add(db, await proposal(RESPONSE));
    if (!r.ok) throw new Error(r.message);
    expect(r.approved).toMatchObject({ existing_already: 1, existing_approved: 0 });
    expect(row(db, lic.content_item_id).trust_status).toBe("approved_trusted");
    for (const batch_id of r.approved!.batch_ids) expect(undoBulkChange(db, { batch_id, actor_id: "connor.laughlin", may_edit: true }).ok).toBe(true);
    const made = db.select().from(S.content_items).all().find((e) => e.content_text_or_reference === NEW_ANSWER)!;
    expect(made.trust_status).not.toMatch(/^approved/);
    expect(row(db, lic.content_item_id).trust_status).toBe("approved_trusted");
  });

  it("needs the date it was sent, since the approval names it", async () => {
    const { db } = library();
    expect(await add(db, await proposal(RESPONSE), { sent_on: null })).toMatchObject({ ok: false, message: "Give the date it was sent. The approval names that date." });
    expect(db.select().from(S.shipped_answers).all()).toHaveLength(0);
  });

  it("without the box, nothing is approved (D-254 as before)", async () => {
    const { db } = library();
    const r = await add(db, await proposal(RESPONSE), { approved_before_sent: false });
    expect(r.ok && r.approved).toBeUndefined();
    expect(db.select().from(S.content_items).all().every((e) => !e.trust_status.startsWith("approved"))).toBe(true);
  });

  it("keeps a person's own decision on an existing entry with the same words", async () => {
    const { db, lic } = library();
    db.update(S.content_items).set({ trust_status: "opportunity_specific" }).run();
    const r = await add(db, await proposal(RESPONSE));
    if (!r.ok) throw new Error(r.message);
    expect(row(db, lic.content_item_id).trust_status).toBe("opportunity_specific");
    expect(r.approved).toMatchObject({ existing_kept: 1, existing_approved: 0 });
    expect(r.lines).toContain("1 existing answer kept as a person decided");
    expect(r.lines!.some((l) => l.startsWith("0 "))).toBe(false);
  });

  it("touches only this file's pieces, never an earlier file sent to the same buyer that day", async () => {
    const { db } = library();
    const earlier = await add(db, await proposal([p("Describe your hospital billing team.", "TSIQuestionNumber"), p(NEW_ANSWER)]), { approved_before_sent: false });
    expect(earlier.ok).toBe(true);
    const r = await add(db, await proposal([p("Describe your licensing.", "TSIQuestionNumber"), p(LICENSES)], "2026-10-03T15:00:00Z"));
    if (!r.ok) throw new Error(r.message);
    expect(r.approved).toMatchObject({ approved: 1, waiting: 0 });
    // The earlier file's new answer still waits in From RFPs for a person.
    expect(libraryInbox(db).open.filter((c) => c.bid).map((c) => c.question)).toEqual(["Describe your hospital billing team."]);
  });

  it("leaves an answer that names the buyer in From RFPs", async () => {
    const { db } = library();
    const r = await add(db, await proposal([p("Describe your hospital billing team.", "TSIQuestionNumber"), p(`${NEW_ANSWER} Denver Health families get the same team.`)]));
    if (!r.ok) throw new Error(r.message);
    expect(r.approved).toMatchObject({ approved: 0, waiting: 1 });
  });

  it("follows the bulk switch: with bulk approval off, the upload is refused before anything is added", async () => {
    const { db } = library();
    const spy = vi.spyOn(policy.library.bulk_approve_max, "value", "get").mockReturnValue(0);
    try {
      expect(await add(db, await proposal(RESPONSE))).toMatchObject({ ok: false, message: expect.stringMatching(/^Approving many entries at once is off/) });
      expect(db.select().from(S.shipped_answers).all()).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("words one result of each kind in plain lines", () => {
    expect(approvedSentLines(45, "Bureau of the Fiscal Service", "2026-11-04", { approved: 40, existing_approved: 2, existing_already: 2, existing_kept: 1, near_same: 2, too_short: 1, held: [{ id: "c-1", title: "HITRUST", why: "x" }], waiting: 3, batch_ids: [] })).toEqual({
      head: "45 answers found in the proposal to Bureau of the Fiscal Service.",
      lines: [
        "38 answers approved under your name as sent on Nov 4, 2026",
        "2 existing answers approved now",
        "2 existing answers were already approved",
        "1 existing answer kept as a person decided",
        "1 entry not approved, because the checks flagged it",
        "3 answers wait in From RFPs for a person",
        "2 answers are already in the library in nearly the same words, so nothing was added",
        "1 answer was too short to add",
      ],
    });
  });
});
