import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { afterAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { decideCandidate, libraryInbox } from "./inbox";
import { addedBidKey, addedProposalsFor, addSubmittedProposal, isAddedBid, withoutPricing, type ProposalAdded } from "./proposal-upload";
import { importShipped, shippedEvidence } from "./shipped";
import { inboxBids, openBidKey } from "./inbox-bids";
import { bidRow } from "./inbox-bid-name";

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

const NOW = new Date("2026-10-19T17:00:00Z");
const store = fs.mkdtempSync(path.join(os.tmpdir(), "proposals-"));
afterAll(() => fs.rmSync(store, { recursive: true, force: true }));
const add = async (db: Db, buffer: Buffer, extra: { buyer?: string; sent_on?: string | null; file_name?: string; rfp_id?: string } = {}) =>
  // The AI reader is off in these tests, so every add is read at once.
  addSubmittedProposal(db, { file_name: "TSI Response to Denver Health.docx", buffer, buyer: "Denver Health", sent_on: "2026-10-01", actor_id: "nikki.parker", storeDir: store, ...extra }, NOW) as Promise<ProposalAdded | { ok: false; message: string }>;

describe("adding a submitted proposal (D-254)", () => {
  it("matches each answer to the library, leaves pricing out, and records who added it", async () => {
    const { db, lic, sec } = library();
    const r = await add(db, await proposal(RESPONSE));
    if (!r.ok) throw new Error(r.message);
    expect(r.report).toMatchObject({ pieces: 3, added: 3, by_match: { same: 1, newer: 1, older: 0, new: 1 } });
    expect(r.message).toContain("1 repeats a library entry and counts toward its bids sent");
    expect(r.message).toContain("From RFPs");

    const rows = db.select().from(S.shipped_answers).all();
    expect(rows.every((x) => x.bid_key === addedBidKey("Denver Health", "2026-10-01") && x.shipped_on === "2026-10-01")).toBe(true);
    expect(rows.some((x) => x.answer_text.includes("18 percent"))).toBe(false);
    expect(shippedEvidence(db).get(lic.content_item_id)?.bids).toBe(1);

    const event = db.select().from(S.workflow_events).all().find((e) => e.event_type === "content.shipped_imported")!;
    expect(event).toMatchObject({ actor_type: "user", actor_id: "nikki.parker" });
    expect(event.metadata).toMatchObject({ bid_key: addedBidKey("Denver Health", "2026-10-01"), pricing_left_out: 1 });
    // The Word file is kept as it came, once, by its content.
    const kept = (event.metadata as { checksum: string }).checksum;
    expect(fs.existsSync(path.join(store, `${kept}.docx`))).toBe(true);

    // The newer wording offers the entry's next version; the new answer offers an entry. Both sit under the proposal.
    const open = libraryInbox(db).open.filter((c) => c.bid);
    expect(open.map((c) => [c.kind, c.question]).sort()).toEqual([
      ["create", "Describe your hospital billing team."],
      ["revise", "Describe your security controls."],
    ]);
    expect(open.find((c) => c.kind === "revise")!.match!.content_item_id).toBe(sec.content_item_id);
    // Nothing on the shelves changed.
    expect(db.select().from(S.content_items).all()).toHaveLength(2);
  });

  it("shows on the RFP it matched, even one the CRM moved past submission", async () => {
    const { db } = library();
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Denver Health - Billing", issuer_name: "Denver Health", lifecycle_state: "awaiting_outcome", submission_deadline: "2026-10-01T16:00:00.000Z" }).returning().get();
    const other = db.insert(S.rfp_opportunities).values({ rfp_name: "Other", issuer_name: "City of Springfield", lifecycle_state: "awaiting_outcome", submission_deadline: "2026-10-01T16:00:00.000Z" }).returning().get();
    expect(addedProposalsFor(db, rfp.rfp_id)).toEqual([]);
    await add(db, await proposal(RESPONSE));
    expect(addedProposalsFor(db, rfp.rfp_id)).toEqual([
      { file: "TSI Response to Denver Health.docx", sent_on: "2026-10-01", sent_label: "Oct 1, 2026", answers: 3, added_by: "nikki.parker", added_at: expect.any(String) },
    ]);
    expect(addedProposalsFor(db, other.rfp_id)).toEqual([]);
    // Zoom-out step 5: a Library add matched by buyer and day is that RFP's one row, and its bid link opens that row.
    const rows = inboxBids(libraryInbox(db).open).filter((b) => b.rfp_id === rfp.rfp_id);
    expect(rows.map((b) => [b.key, b.name, b.sent_at])).toEqual([[rfp.rfp_id, "Denver Health - Billing", "2026-10-01"]]);
    const bid = db.select().from(S.shipped_answers).get()!.bid_key;
    expect(openBidKey(rows, bidRow(db, `bid:${bid}`))).toBe(rfp.rfp_id);
    expect(bidRow(db, "bid:nothing")).toBe("bid:nothing");
  });

  it("files a final added from its RFP under that bid, whatever the buyer is called, and gives one Undo for its add (zoom-out step 5)", async () => {
    const { db } = library();
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Denver Health - Billing", issuer_name: "Denver Health and Hospital Authority", lifecycle_state: "submitted", submission_deadline: "2026-10-01T16:00:00.000Z" }).returning().get();
    const r = await add(db, await proposal(RESPONSE), { buyer: "", sent_on: null, rfp_id: rfp.rfp_id });
    if (!r.ok) throw new Error(r.message);
    expect(r.message).toContain("None of the 3 answers changed in Word. 3 could not be matched with what you submitted. They are in From RFPs as new.");
    expect(r.batch_id).toMatch(/^bulk-/);
    const rows = db.select().from(S.shipped_answers).all();
    expect(rows.every((x) => x.rfp_id === rfp.rfp_id && x.bid_key === addedBidKey("Denver Health and Hospital Authority", "2026-10-01"))).toBe(true);
  });

  it("adds nothing when the same file is added again, under any buyer or day", async () => {
    const { db } = library();
    const file = await proposal(RESPONSE);
    await add(db, file);
    for (const again of [await add(db, file), await add(db, file, { buyer: "Denver Health Hospital", sent_on: "2026-10-02" })])
      expect(again).toMatchObject({ ok: false, message: "This file was already added as the proposal to Denver Health, sent 2026-10-01. Nothing was added again." });
    expect(db.select().from(S.shipped_answers).all()).toHaveLength(3);
  });

  it("takes the date from the file when none is given", async () => {
    const { db } = library();
    const r = await add(db, await proposal(RESPONSE), { sent_on: null });
    expect(r.ok && r.bid_key).toBe(addedBidKey("Denver Health", "2026-10-02"));
  });

  it("takes the day the file was saved on the team's clock, so a file saved in the evening is not refused as the future", async () => {
    const { db } = library();
    // 01:20 UTC on the 20th is 7:20 PM on the 19th in Central, the team's day when it is added ten minutes later.
    const evening = new Date("2026-10-20T01:30:00Z");
    const r = await addSubmittedProposal(db, { file_name: "TSI Response to Denver Health.docx", buffer: await proposal(RESPONSE, "2026-10-20T01:20:00Z"), buyer: "Denver Health", sent_on: null, actor_id: "nikki.parker", storeDir: store }, evening);
    expect(r.ok && "bid_key" in r && r.bid_key).toBe(addedBidKey("Denver Health", "2026-10-19"));
  });

  it("says what is wrong instead of adding", async () => {
    const { db } = library();
    const file = await proposal(RESPONSE);
    expect(await add(db, file, { file_name: "TSI Response.xls" })).toMatchObject({ ok: false, message: expect.stringContaining("Save an older .doc or .xls file as .docx or .xlsx first.") });
    expect(await add(db, file, { file_name: "TSI Response.pdf" })).toMatchObject({ ok: false, message: "That file could not be read as a PDF." });
    expect(await add(db, file, { buyer: "  " })).toMatchObject({ ok: false, message: "Say which buyer it went to." });
    expect(await add(db, file, { sent_on: "2026-11-30" })).toMatchObject({ ok: false, message: "The date it was sent cannot be in the future." });
    expect(await add(db, Buffer.from("not a zip"))).toMatchObject({ ok: false });
    expect(await add(db, await proposal([p("Just a title page.")]))).toMatchObject({ ok: false, message: expect.stringContaining("No answers") });
    expect(db.select().from(S.shipped_answers).all()).toHaveLength(0);
  });

  it("an answer taken into a new entry counts that bid toward it", async () => {
    const { db } = library();
    await add(db, await proposal(RESPONSE));
    const c = libraryInbox(db).open.find((x) => x.kind === "create" && x.bid)!;
    const r = decideCandidate(db, { candidate_id: c.id, decision: { as: "new" }, actor_id: "nikki.parker" });
    if (!r.ok) throw new Error(r.message);
    expect(shippedEvidence(db).get(r.content_item_id!)?.bids).toBe(1);
    expect(libraryInbox(db).open.some((x) => x.id === c.id)).toBe(false);
  });

  it("never offers the past-year import's unmatched pieces as new entries", () => {
    const { db } = library();
    importShipped(db, [
      { bid_key: "Government/Shelbyville", buyer: "Shelbyville", entity: "TSI", line_of_business: null, shipped_on: "2026-08-01", kind: "question", question: "Team?", section: "", answer: NEW_ANSWER, file: "x.docx", ordinal: 1 },
    ]);
    expect(isAddedBid("Government/Shelbyville")).toBe(false);
    expect(libraryInbox(db).open).toHaveLength(0);
  });
});

async function workbook(rows: string[][], sheets: Record<string, string[][]> = {}): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.modified = new Date("2026-10-03T15:00:00Z");
  for (const [name, r] of Object.entries({ Questionnaire: rows, ...sheets })) book.addWorksheet(name).addRows(r);
  return Buffer.from(await book.xlsx.writeBuffer());
}

const FILLED = [
  ["ID", "Question", "Response"],
  ["1", "Describe your licensing.", LICENSES],
  ["2", "Describe your security controls.", SECURITY_NOW],
  ["3", "Describe your hospital billing team.", NEW_ANSWER],
  ["4", "Describe your call recording.", ""],
];

describe("adding a submitted proposal from Excel (D-533)", () => {
  it("runs the same gate as Word: match, pricing left out, kept by its hash as .xlsx, and says what it found", async () => {
    const { db, lic } = library();
    const r = await add(db, await workbook(FILLED, { Pricing: [["ID", "Question", "Response"], ["1", "State your fee.", PRICE], ["2", "State your terms.", PRICE]] }), { file_name: "TSI Response.xlsx" });
    if (!r.ok) throw new Error(r.message);
    expect(r.report).toMatchObject({ pieces: 3, by_match: { same: 1, newer: 1, new: 1 } });
    expect(r.found).toBe("Found 3 questions with answers on 1 sheet. Left out: 2 pricing answers.");
    expect(shippedEvidence(db).get(lic.content_item_id)?.bids).toBe(1);
    expect(db.select().from(S.shipped_answers).all().some((x) => x.answer_text.includes("18 percent"))).toBe(false);
    const event = db.select().from(S.workflow_events).all().find((e) => e.event_type === "content.shipped_imported")!;
    const m = event.metadata as { checksum: string; format: string; file_path: string };
    expect(m.format).toBe("workbook");
    expect(fs.existsSync(path.join(store, `${m.checksum}.xlsx`))).toBe(true);
  });

  it("refuses the same workbook again, and takes the day it was saved when none is given", async () => {
    const { db } = library();
    const file = await workbook(FILLED);
    const first = await add(db, file, { file_name: "TSI Response.xlsx", sent_on: null });
    expect(first.ok && first.bid_key).toBe(addedBidKey("Denver Health", "2026-10-03"));
    expect(await add(db, file, { file_name: "TSI Response.xlsx", buyer: "Denver Health Medical" })).toMatchObject({ ok: false, message: expect.stringContaining("already added") });
  });

  it("says how a workbook must look when it finds no answers", async () => {
    const { db } = library();
    const r = await add(db, await workbook([["Topic", "Owner", "Date"], ["Kickoff", "Nikki", "May"], ["Reports", "Joana", "June"]]), { file_name: "TSI Response.xlsx" });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("such as Question and Response") });
  });
});

describe("pricing pieces (Connor, Nov 18: figures stay out)", () => {
  const piece = (question: string, answer: string) => ({ kind: "question" as const, question, section: "", answer, ordinal: 1 });
  it("keeps text that explains how TSI charges, and drops a pricing piece with any figure", () => {
    const how = piece("4.2 Describe your pricing methodology.", "Pricing is structured using fully burdened hourly production rates aligned to call orders.");
    const fee = piece("Describe your pricing.", PRICE);
    const rate = piece("State your pricing.", "Tier 1 accounts are charged 12.5 of each collected amount.");
    const words = piece("Describe your pricing.", "Our fee is twenty-two percent of recoveries.");
    const other = piece("Describe your licensing.", "TSI holds 50 state licenses.");
    expect(withoutPricing([how, fee, rate, words, other])).toEqual([how, other]);
    // Forms the figure rules miss are dropped too (builder's review).
    const missed = ["TSI charges twelve per loan placed.", "Our fee is eighteen points of each recovery.", "Fees range from eight to twelve basis points.", "A flat fee of forty-five a debtor.", "Fees are ０．５％", "TSI charges a dozen dollars a file."];
    expect(withoutPricing(missed.map((a) => piece("Describe your pricing.", a)))).toEqual([]);
    expect(withoutPricing([piece("", "45 per debtor, billed monthly.")].map((p) => ({ ...p, section: "Pricing" })))).toEqual([]);
  });

  it("keeps a Word answer on how TSI prices under a pricing section, and drops one with a price in words", async () => {
    const { db } = library();
    const METHOD = "Pricing is structured using fully burdened hourly production rates aligned to call orders.";
    const body = [p("SECTION 3 – PRICING", "Heading1"), p("Describe your pricing approach.", "TSIQuestionNumber"), p(METHOD), p("State your fee.", "TSIQuestionNumber"), p("TSI charges twelve per loan placed.")];
    const r = await add(db, await proposal(body));
    if (!r.ok) throw new Error(r.message);
    const kept = db.select().from(S.shipped_answers).all().map((x) => x.answer_text);
    expect(kept).toContain(METHOD);
    expect(kept.some((t) => t.includes("twelve"))).toBe(false);
  });
});
