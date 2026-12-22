import { eq } from "drizzle-orm";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { contentHash, contentVersions } from "@/lib/library/edit";
import { currentVersion } from "@/lib/review/states";
import { decideProposed as decideChange } from "@/lib/changes/proposed";
import { changeRows } from "./changes-view";
import { documentImport, importEditedDocument, readTaggedDocx } from "./upload";
import { answersWorkingCopy, libraryWorkingCopy } from "./word";
import { libraryCopyOutcome, rfpCopyOutcome } from "./upload-lines";
import { PLACEHOLDER, citedOrder, formatTag, normalizeText, parseTag, restoreMarkers, shortenMarkers, withoutMarkers } from "./word-tags";
import { wordsHash } from "./proposal/word-fields";
import { answerTable } from "./proposal/fill";
import { buildProposal } from "./proposal/build";
import { parseBlocks, type TableBlock } from "@/lib/text/rich";

const A = "9281c018-9216-40bc-92c6-03d41211f61d";
const B = "1ed2ea1f-3e4a-4363-ad69-85a2ac5d3584";

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI RFP", issuer_name: "SGI", line_of_business: "TSI_CANADA" }).returning().get();
  const req = (label: string, ordinal: number) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: `Question ${label}`, normalized_requirement: label, category: "security", source_label: label }).returning().get();
  const q1 = req("4.01", 0), q2 = req("4.02", 1), q3 = req("4.03", 2);
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q1.requirement_id, version: 1, response_text: `We use RBAC. [${A}; ${B}]\n\nAccess is reviewed quarterly. [${B}]` }).run();
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q2.requirement_id, version: 2, response_text: "MFA for every account.", status: "approved" }).run();
  const entry = db
    .insert(S.content_items)
    .values({ title: "Payment options", content_type: "atomic_answer", content_text_or_reference: "Mail, phone and online.", content_hash: contentHash("Payment options", "Mail, phone and online."), origin: "responsive_export" })
    .returning()
    .get();
  return { db, rfp_id: rfp.rfp_id, q1, q2, q3, entry };
}

/** Plays the part of Word: swaps text inside the document XML, optionally as a tracked insertion. */
/** D-236: a picture pasted into a box, drawn from a picture the package already holds (the cover's). */
async function pastedPicture(buffer: Buffer): Promise<string> {
  const rels = await (await JSZip.loadAsync(buffer)).file("word/_rels/document.xml.rels")!.async("string");
  const rId = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="media\/[^"]+"/.exec(rels)?.[1];
  expect(rId).toBeTruthy();
  return `<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:docPr id="99" name="Pasted"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${rId}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}

async function editInWord(buffer: Buffer, edits: Array<[string, string]>, tracked?: { insert: string; after: string; author: string }): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  let xml = await zip.file("word/document.xml")!.async("string");
  for (const [from, to] of edits) {
    expect(xml).toContain(from);
    xml = xml.replace(from, to);
  }
  if (tracked) {
    const i = xml.indexOf(tracked.after);
    const runEnd = xml.indexOf("</w:r>", i) + "</w:r>".length;
    xml = `${xml.slice(0, runEnd)}<w:ins w:id="90" w:author="${tracked.author}" w:date="2026-09-24T10:00:00Z"><w:r><w:t xml:space="preserve">${tracked.insert}</w:t></w:r></w:ins><w:del w:id="91" w:author="${tracked.author}"><w:r><w:delText>deleted words</w:delText></w:r></w:del>${xml.slice(runEnd)}`;
  }
  zip.file("word/document.xml", xml);
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("tags and citation markers", () => {
  it("formats and parses a tag, and refuses anything else", () => {
    const tag = { target_type: "response_item" as const, target_id: A, version: 3, mode: "w" as const };
    expect(parseTag(formatTag(tag))).toEqual(tag);
    expect(formatTag(tag).length).toBeLessThanOrEqual(64);
    expect(parseTag("tsi:x:nope")).toBeNull();
  });

  it("shortens markers for Word and restores them from the base text", () => {
    const base = `One. [${A}; ${B}]\n\nTwo. [${B}]`;
    expect(citedOrder(base)).toEqual([A, B]);
    const short = shortenMarkers(base);
    expect(short).toBe("One. [S1; S2]\n\nTwo. [S2]");
    expect(restoreMarkers("One, edited. [S1; S2]\n\nTwo. [S2] Three. [S9]", base)).toBe(`One, edited. [${A}; ${B}]\n\nTwo. [${B}] Three. [S9]`);
    expect(withoutMarkers(base)).toBe("One.\n\nTwo.");
  });
});

describe("Word round trip", () => {
  it("exports every question in tagged controls and reads the same words back unchanged", async () => {
    const { db, rfp_id, q1, q3 } = seed();
    const { buffer, count } = await answersWorkingCopy(db, rfp_id);
    expect(count).toBe(3);
    const { items } = await readTaggedDocx(buffer);
    expect(items.map((i) => [i.tag.target_id, i.tag.version, i.tag.mode])).toEqual([
      [q1.requirement_id, 1, "w"],
      [expect.any(String), 2, "w"],
      [q3.requirement_id, 0, "w"],
    ]);
    expect(items[0].text).toBe("We use RBAC. [S1; S2]\n\nAccess is reviewed quarterly. [S2]");
    const r = await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, found: 3, unchanged: 3, changed: 0 });
  });

  it("writes an answer's headings as TSI Heading 1 and 2 and reads them back, from Word's Heading styles too (D-276)", async () => {
    const { db, rfp_id, q2 } = seed();
    db.insert(S.response_items).values({ rfp_id, requirement_id: q2.requirement_id, version: 3, response_text: "# Access\n\n## Keys\n\nMFA for every account." }).run();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    expect(xml).toContain('<w:pStyle w:val="TSIHeading1"/>');
    expect(xml).not.toContain("# Access");
    expect((await readTaggedDocx(buffer)).items[1].text).toBe("# Access\n\n## Keys\n\nMFA for every account.");
    const same = await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer, actor_id: "nikki.parker" });
    expect(same).toMatchObject({ ok: true, unchanged: 3, changed: 0 });
    // A person sets "Keys" in Word's own Heading 1 instead.
    const restyled = await editInWord(buffer, [['<w:pStyle w:val="TSIHeading2"/>', '<w:pStyle w:val="Heading1"/>']]);
    expect((await readTaggedDocx(restyled)).items[1].text).toBe("# Access\n\n# Keys\n\nMFA for every account.");
  });

  it("prints a heading that starts small as TSI Heading 1, keeps '# of FTEs' as body text, and an older copy uploads as no change (D-425)", async () => {
    const { db, rfp_id, q2 } = seed();
    const text = "# myTSI — Client Reporting Portal\n\n# of FTEs: 40\n\nMFA for every account.";
    db.insert(S.response_items).values({ rfp_id, requirement_id: q2.requirement_id, version: 3, response_text: text }).run();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    // The heading in TSI Heading 1 with no "#"; "# of FTEs" in the body text, as written.
    expect(xml).toMatch(/<w:pStyle w:val="TSIHeading1"\/>(?:(?!<\/w:p>)[\s\S])*myTSI — Client Reporting Portal/);
    expect(xml).not.toContain("# myTSI");
    expect(xml).toContain("# of FTEs: 40");
    expect((await readTaggedDocx(buffer)).items[1].text).toBe(text);
    expect(await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer, actor_id: "nikki.parker" })).toMatchObject({ ok: true, unchanged: 3, changed: 0 });
    // A copy downloaded before D-425 printed the line as body text with its "#": it reads as the same words.
    const older = await editInWord(buffer, [
      ['<w:pStyle w:val="TSIHeading1"/>', ""],
      ["myTSI — Client Reporting Portal", "# myTSI — Client Reporting Portal"],
    ]);
    const read = (await readTaggedDocx(older)).items[1].text;
    expect(read).toBe(text);
    expect(normalizeText(read)).toBe(normalizeText(text));
    expect(wordsHash(read)).toBe(wordsHash(text));
    expect(await importEditedDocument(db, { rfp_id, file_name: "older copy.docx", buffer: older, actor_id: "nikki.parker" })).toMatchObject({ ok: true, unchanged: 3, changed: 0 });
  });

  it("refuses to accept a Word heading that starts small, says what to change in its row, and takes it once fixed (D-425)", async () => {
    const { db, rfp_id, q2 } = seed();
    db.insert(S.response_items).values({ rfp_id, requirement_id: q2.requirement_id, version: 3, response_text: "# Access\n\nMFA for every account." }).run();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const edited = await editInWord(buffer, [[">Access<", ">overview<"]]);
    const r = await importEditedDocument(db, { rfp_id, file_name: "edits.docx", buffer: edited, actor_id: "nikki.parker" });
    if (!r.ok) throw new Error(r.message);
    const change = documentImport(db, r.document_import_id)!.changes.find((c) => c.target_id === q2.requirement_id)!;
    expect(change.proposed_text).toBe("# overview\n\nMFA for every account.");
    const line = 'A heading must start with a capital letter: change "overview" to "Overview".';
    expect(changeRows(db, [change])[0].heading_problem).toBe(line);
    expect(decideChange(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker" })).toEqual({ ok: false, message: line, code: "invalid_input" });
    expect(currentVersion(db, q2.requirement_id)!.version).toBe(3);
    expect(decideChange(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", edited_text: "# Overview\n\nMFA for every account." })).toMatchObject({ ok: true, version: 4 });
    expect(currentVersion(db, q2.requirement_id)!.response_text).toBe("# Overview\n\nMFA for every account.");
  });

  it("writes an answer's Heading 3 as TSI Heading 3 and reads it back, from Word's Heading 4 and down too (D-334)", async () => {
    const { db, rfp_id, q2 } = seed();
    db.insert(S.response_items).values({ rfp_id, requirement_id: q2.requirement_id, version: 3, response_text: "## Access\n\n### Keys\n\nMFA for every account." }).run();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    expect(xml).toContain('<w:pStyle w:val="TSIHeading3"/>');
    expect((await readTaggedDocx(buffer)).items[1].text).toBe("## Access\n\n### Keys\n\nMFA for every account.");
    const deeper = await editInWord(buffer, [['<w:pStyle w:val="TSIHeading3"/>', '<w:pStyle w:val="Heading5"/>']]);
    expect((await readTaggedDocx(deeper)).items[1].text).toBe("## Access\n\n### Keys\n\nMFA for every account.");
  });

  it("writes an answer's tables and Lead into the working copy and reads them back, a table added in Word too (D-278)", async () => {
    const { db, rfp_id, q2 } = seed();
    const text = "[[style:lead]] Three clients.\n\n| Client name | ChristianaCare |\n| Contact | Inez *Tarrach* |\n\n| Role | Lead |\n|---|---|\n| Manager | Jennifer |\n| Analyst | Sam |";
    db.insert(S.response_items).values({ rfp_id, requirement_id: q2.requirement_id, version: 3, response_text: text }).run();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    expect(xml).toContain('<w:pStyle w:val="TSILead"/>');
    expect(xml).toContain("<w:tbl>");
    expect(xml).not.toContain("| Client name");
    expect((await readTaggedDocx(buffer)).items[1].text).toBe(text);
    expect(await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer, actor_id: "nikki.parker" })).toMatchObject({ ok: true, changed: 0 });
    // A writer changes a cell in Word: the change comes back as table lines.
    const edited = await editInWord(buffer, [[">ChristianaCare<", ">ChristianaCare Health<"]]);
    expect((await readTaggedDocx(edited)).items[1].text).toBe(text.replace("ChristianaCare |", "ChristianaCare Health |"));
  });

  it("keeps each cell under its own column when a writer merges cells in Word (D-462)", async () => {
    const { db, rfp_id, q2 } = seed();
    const text = "| Module | Course | Topics |\n|---|---|---|\n| Group | Item one | Detail one |\n| Fundamentals | Item two | Detail two |";
    db.insert(S.response_items).values({ rfp_id, requirement_id: q2.requirement_id, version: 3, response_text: text }).run();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    const cells = [...xml.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((m) => m[0]);
    // Word merges "Group" with "Item one" (one cell two columns wide), and "Fundamentals" with the cell above it.
    const across = cells[3].replace("<w:tcPr>", '<w:tcPr><w:gridSpan w:val="2"/>');
    const down = cells[6].replace("<w:tcPr>", "<w:tcPr><w:vMerge/>").replace(">Fundamentals<", "><");
    const edited = await editInWord(buffer, [
      [cells[3] + cells[4], across],
      [cells[6], down],
    ]);
    expect((await readTaggedDocx(edited)).items[1].text).toBe("| Module | Course | Topics |\n|---|---|---|\n| Group |  | Detail one |\n|  | Item two | Detail two |");
  });

  it("keeps merged cells through the Word copy and back, and in the branded proposal (D-463)", async () => {
    const { db, rfp_id, q2 } = seed();
    db.insert(S.people).values({ person_id: "writer.one", name: "Writer One" }).onConflictDoNothing().run();
    const text = "| New Hire Training Modules | < | < |\n|---|---|---|\n| Collection Fundamentals | Collections Overview | Overview of the industry |\n| ^ | Compliance | Federal collection laws |";
    db.insert(S.response_items).values({ rfp_id, requirement_id: q2.requirement_id, version: 3, response_text: text }).run();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    expect(xml).toContain('<w:gridSpan w:val="3"/>');
    expect(xml).toMatch(/<w:vMerge w:val="restart"\/>/);
    expect(xml).not.toMatch(/>\s*[<^]\s*</);
    expect((await readTaggedDocx(buffer)).items[1].text).toBe(text);
    expect(await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer, actor_id: "writer.one" })).toMatchObject({ ok: true, changed: 0 });
    const branded = answerTable(parseBlocks(text)[0] as TableBlock);
    expect(branded).toContain('<w:gridSpan w:val="3"/>');
    expect(branded.match(/<w:vMerge\/>/g)).toHaveLength(1);
    expect(branded.match(/<w:tc>/g)).toHaveLength(1 + 3 + 3);
  });

  it("reads a merged cell that claims more columns than Word allows as Word's limit (D-462)", async () => {
    const { db, rfp_id, q2 } = seed();
    db.insert(S.response_items).values({ rfp_id, requirement_id: q2.requirement_id, version: 3, response_text: "| a | b |\n|---|---|\n| c | d |" }).run();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    const cell = [...xml.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((m) => m[0])[2];
    const edited = await editInWord(buffer, [[cell, cell.replace("<w:tcPr>", '<w:tcPr><w:gridSpan w:val="2000000000"/>')]]);
    const rows = (await readTaggedDocx(edited)).items[1].text.split("\n");
    expect(rows[2].split("|").length - 2).toBe(64);
  });

  it("reads the words beside a drawing that points at no picture, and raises nothing for it (D-233)", async () => {
    const { db, rfp_id } = seed();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const picture = `<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"/></w:drawing></w:r>`;
    const file = await editInWord(buffer, [["MFA for every account.</w:t></w:r>", `MFA for every account.</w:t></w:r>${picture}`]]);
    const { items } = await readTaggedDocx(file);
    expect(items.map((i) => i.pictures.length)).toEqual([0, 0, 0]);
    expect(items[1].text).toBe("MFA for every account.");
    const r = await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer: file, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, unchanged: 3, changed: 0, pictures: 0 });
  });

  it("turns an edit, a tracked change and a new answer into changes a person accepts or rejects", async () => {
    const { db, rfp_id, q1, q2, q3 } = seed();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const edited = await editInWord(
      buffer,
      [
        ["We use RBAC.", "We use role-based access control."],
        ["No answer yet: write it in the box below", "No answer yet: write it in the box below"],
      ],
      { insert: " Hardware keys too.", after: "MFA for every account.", author: "Shivam Raykhere" },
    );
    // Word writes the new answer for 4.03 over its placeholder words and drops the placeholder flag.
    const zip = await JSZip.loadAsync(edited);
    let xml = await zip.file("word/document.xml")!.async("string");
    const tag = formatTag({ target_type: "response_item", target_id: q3.requirement_id, version: 0, mode: "w" });
    const at = xml.indexOf(tag);
    const content = xml.indexOf("<w:sdtContent>", at) + "<w:sdtContent>".length;
    const contentEnd = xml.indexOf("</w:sdtContent>", content);
    xml = `${xml.slice(0, at)}${xml.slice(at, content).replace("<w:showingPlcHdr/>", "")}<w:p><w:r><w:t>Sessions time out after 15 minutes.</w:t></w:r></w:p>${xml.slice(contentEnd)}`;
    zip.file("word/document.xml", xml);
    const file = await zip.generateAsync({ type: "nodebuffer" });

    const r = await importEditedDocument(db, { rfp_id, file_name: "SGI edits.docx", buffer: file, actor_id: "nikki.parker" });
    if (!r.ok) throw new Error(r.message);
    expect(r).toMatchObject({ found: 3, unchanged: 0, changed: 3 });
    const { changes } = documentImport(db, r.document_import_id)!;
    const byReq = new Map(changes.map((c) => [c.target_id, c]));
    expect(byReq.get(q1.requirement_id)!.proposed_text).toBe(`We use role-based access control. [${A}; ${B}]\n\nAccess is reviewed quarterly. [${B}]`);
    expect(byReq.get(q2.requirement_id)).toMatchObject({ proposed_text: "MFA for every account. Hardware keys too.", authors: ["Shivam Raykhere"], base_version: 2 });
    expect(byReq.get(q3.requirement_id)).toMatchObject({ proposed_text: "Sessions time out after 15 minutes.", base_version: 0, current_version: 0 });

    // Nothing changed yet.
    expect(currentVersion(db, q1.requirement_id)!.version).toBe(1);

    expect(decideChange(db, { change_id: byReq.get(q1.requirement_id)!.proposed_change_id, decision: "accepted", actor_id: "nikki.parker" })).toMatchObject({ ok: true, version: 2 });
    expect(currentVersion(db, q1.requirement_id)!.response_text).toContain(`role-based access control. [${A}; ${B}]`);
    // The approved answer's edit clears the approval, like any edit.
    expect(decideChange(db, { change_id: byReq.get(q2.requirement_id)!.proposed_change_id, decision: "accepted", actor_id: "nikki.parker" })).toMatchObject({ ok: true, version: 3 });
    expect(currentVersion(db, q2.requirement_id)!.status).toBe("needs_domain_review");
    expect(decideChange(db, { change_id: byReq.get(q3.requirement_id)!.proposed_change_id, decision: "rejected", actor_id: "nikki.parker" })).toMatchObject({ ok: true, version: null });
    expect(currentVersion(db, q3.requirement_id)).toBeUndefined();
    expect(decideChange(db, { change_id: byReq.get(q3.requirement_id)!.proposed_change_id, decision: "accepted", actor_id: "nikki.parker" }).ok).toBe(false);

    const events = db.select().from(S.workflow_events).where(eq(S.workflow_events.correlation_id, `import-${r.document_import_id}`)).all();
    // The new version shares the upload's correlation, so the timeline reads each accept as one act.
    expect(events.map((e) => e.event_type)).toEqual(["document_import.uploaded", "proposed_change.proposed", "response_item.edited", "proposed_change.accepted", "response_item.edited", "proposed_change.accepted", "proposed_change.rejected"]);
 
    // The same file again lists nothing it already listed.
    const again = await importEditedDocument(db, { rfp_id, file_name: "SGI edits.docx", buffer: file, actor_id: "nikki.parker" });
    expect(again).toMatchObject({ ok: true, found: 3, unchanged: 3, changed: 0 });
  });

  it("keeps an app edit made after the export: both sides stay in the history", async () => {
    const { db, rfp_id, q2 } = seed();
    const { buffer } = await answersWorkingCopy(db, rfp_id, { requirement_ids: [q2.requirement_id] });
    const latest = currentVersion(db, q2.requirement_id)!;
    db.insert(S.response_items).values({ ...latest, response_item_id: crypto.randomUUID(), version: 3, response_text: "MFA for all accounts, edited in the app." }).run();
    const r = await importEditedDocument(db, { rfp_id, file_name: "one.docx", buffer: await editInWord(buffer, [["MFA for every account.", "MFA for every account, edited in Word."]]), actor_id: "nikki.parker" });
    if (!r.ok) throw new Error(r.message);
    const [change] = documentImport(db, r.document_import_id)!.changes;
    expect(change).toMatchObject({ base_version: 2, current_version: 3 });
    // Another app edit while the change waits: the row names the version there now, not the one at upload.
    db.insert(S.response_items).values({ ...latest, response_item_id: crypto.randomUUID(), version: 4, response_text: "MFA for all accounts, edited again." }).run();
    expect(changeRows(db, [change])[0]).toMatchObject({ current_version: 4, current_text: "MFA for all accounts, edited again." });
    expect(decideChange(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker" })).toMatchObject({ ok: true, version: 5 });
  });

  it("gives an empty box placeholder words that read back as empty", async () => {
    const { db, rfp_id, q3 } = seed();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    const tag = formatTag({ target_type: "response_item", target_id: q3.requirement_id, version: 0, mode: "w" });
    const box = xml.slice(xml.indexOf(tag), xml.indexOf("</w:sdt>", xml.indexOf(tag)));
    expect(box).toContain("<w:showingPlcHdr/>");
    expect(box).toContain(PLACEHOLDER);
    expect(xml.match(/showingPlcHdr/g)).toHaveLength(1);
    const { items } = await readTaggedDocx(buffer);
    expect(items[2].text).toBe("");
  });

  it("reads an answer typed beside an empty box Word collapsed into its paragraph", async () => {
    const { db, rfp_id, q3 } = seed();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const zip = await JSZip.loadAsync(buffer);
    let xml = await zip.file("word/document.xml")!.async("string");
    const tag = formatTag({ target_type: "response_item", target_id: q3.requirement_id, version: 0, mode: "w" });
    const start = xml.lastIndexOf("<w:sdt>", xml.indexOf(tag));
    const end = xml.indexOf("</w:sdt>", start) + "</w:sdt>".length;
    // What Word saved for Connor's copy: a zero-width control, then the tracked typing after it.
    const collapsed =
      `<w:p><w:sdt><w:sdtPr><w:tag w:val="${tag}"/></w:sdtPr><w:sdtEndPr/><w:sdtContent/></w:sdt>` +
      `<w:ins w:id="0" w:author="Laughlin, Connor"><w:r><w:t xml:space="preserve">TSI is </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>fully</w:t></w:r><w:r><w:t xml:space="preserve"> licensed in Canada.</w:t></w:r></w:ins></w:p>`;
    xml = `${xml.slice(0, start)}${collapsed}${xml.slice(end)}`;
    zip.file("word/document.xml", xml);
    const file = await zip.generateAsync({ type: "nodebuffer" });

    const { items } = await readTaggedDocx(file);
    expect(items[2]).toMatchObject({ text: "TSI is **fully** licensed in Canada.", authors: ["Laughlin, Connor"] });
    const r = await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer: file, actor_id: "connor" });
    expect(r).toMatchObject({ ok: true, found: 3, unchanged: 2, changed: 1 });
  });

  it("round-trips a library entry as its next version, via document_import", async () => {
    const { db, entry } = seed();
    const { buffer } = await libraryWorkingCopy(db, [entry.content_item_id]);
    const r = await importEditedDocument(db, { rfp_id: null, file_name: "entry.docx", buffer: await editInWord(buffer, [["Mail, phone and online.", "Mail, phone, online and ACH."]]), actor_id: "nikki.parker" });
    if (!r.ok) throw new Error(r.message);
    const [change] = documentImport(db, r.document_import_id)!.changes;
    expect(decideChange(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker" })).toMatchObject({ ok: true, version: 2 });
    expect(contentVersions(db, entry.content_item_id).at(-1)).toMatchObject({ via: "document_import", body: "Mail, phone, online and ACH.", related_object_id: r.document_import_id });
  });

  it("reads an old Word picture once, and names a picture or chart an answer cannot show instead of offering it (D-460)", async () => {
    const { db, rfp_id } = seed();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const zip = await JSZip.loadAsync(buffer);
    const rels = await zip.file("word/_rels/document.xml.rels")!.async("string");
    const png = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="media\/[^"]+\.png"/.exec(rels)?.[1];
    expect(png).toBeTruthy();
    // An EMF picture, as a chart pasted from Excel often is.
    zip.file("word/media/chart1.emf", Buffer.from([1, 0, 0, 0, 0x20, 0x45, 0x4d, 0x46]));
    zip.file("word/_rels/document.xml.rels", rels.replace("</Relationships>", '<Relationship Id="rIdEmf" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/chart1.emf"/></Relationships>'));
    const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
    const drawing = (inner: string) => `<w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:docPr id="98" name="x"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData>${inner}</a:graphicData></a:graphic></wp:inline></w:drawing>`;
    const blip = (rId: string) => `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip ${R} r:embed="${rId}"/></pic:blipFill></pic:pic>`;
    const vml = `<w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" alt="Org chart"><v:imagedata ${R} r:id="${png}"/></v:shape></w:pict>`;
    // Word 2010 and later: the drawing in mc:Choice, and the same picture again in mc:Fallback for older readers.
    const both = `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="wps">${drawing(blip(png!))}</mc:Choice><mc:Fallback>${vml}</mc:Fallback></mc:AlternateContent>`;
    const chart = drawing(`<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ${R} r:id="rIdChart"/>`);
    // A picture inside a text box: the box's own pict or drawing holds the picture's, and the picture is read once.
    const inBox = (pic: string) => `<w:txbxContent><w:p><w:r>${pic}</w:r></w:p></w:txbxContent>`;
    const vmlBox = `<w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox>${inBox(vml)}</v:textbox></v:shape></w:pict>`;
    const wpsBox = drawing(`<wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:txbx>${inBox(drawing(blip(png!)))}</wps:txbx></wps:wsp>`);
    let xml = await zip.file("word/document.xml")!.async("string");
    xml = xml.replace("MFA for every account.</w:t></w:r>", `MFA for every account.</w:t></w:r><w:r>${vml}</w:r><w:r>${both}</w:r>`);
    xml = xml.replace("Access is reviewed quarterly.", "Access is reviewed quarterly.</w:t></w:r><w:r>" + drawing(blip("rIdEmf")) + "</w:r><w:r>" + chart + "</w:r><w:r>" + vmlBox + "</w:r><w:r>" + wpsBox + "</w:r><w:r><w:t>");
    zip.file("word/document.xml", xml);
    const file = await zip.generateAsync({ type: "nodebuffer" });

    const { items } = await readTaggedDocx(file);
    expect(items.map((i) => [i.pictures.length, i.unshown])).toEqual([[2, 2], [2, 0], [0, 0]]);
    const r = await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer: file, actor_id: "nikki.parker" });
    // 4.02's two pictures (the VML one, and the one Word kept twice) and 4.01's two in text boxes wait to be decided; 4.01's EMF and chart are named, not offered.
    expect(r).toMatchObject({ ok: true, pictures: 4, pictures_left: 0, pictures_unshown: 1 });
    if (!r.ok) throw new Error(r.message);
    expect((await rfpCopyOutcome(db, rfp_id, file, r)).message).toContain("1 answer has a picture or chart Signet cannot show. Save it as a PNG and add it with Picture.");
  });

  it("says how many paragraphs came in as Body text from a Word style Signet does not keep (D-653)", async () => {
    const { db, rfp_id } = seed();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const zip = await JSZip.loadAsync(buffer);
    const xml = await zip.file("word/document.xml")!.async("string");
    // A person sets one answer's paragraph in Word's Quote style and changes its words.
    zip.file("word/document.xml", xml.replace(/<w:p>(<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*<\/w:pPr>)((?:(?!<\/w:p>)[\s\S])*?)MFA for every account\./, (_m, pPr: string, runs: string) => `<w:p>${pPr.replace("<w:pPr>", '<w:pPr><w:pStyle w:val="Quote"/>')}${runs}MFA for every account and every app.`));
    const file = await zip.generateAsync({ type: "nodebuffer" });
    const r = await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer: file, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, changed: 1, restyled: 1 });
    if (!r.ok) throw new Error(r.message);
    expect((await rfpCopyOutcome(db, rfp_id, file, r)).message).toContain("1 paragraph was in a Word style that Signet does not keep. It came in as Body text.");
  });

  it("counts a style set in Word with no word changed, and never the styles Signet writes for lists and tables (D-653)", async () => {
    const { db, rfp_id, q3 } = seed();
    db.insert(S.response_items).values({ rfp_id, requirement_id: q3.requirement_id, version: 1, response_text: "Steps:\n\n• Notice\n• Call\n\n| Step | Days |\n| --- | --- |\n| Notice | 30 |" }).run();
    for (const [n, build] of [answersWorkingCopy, async (d: Db, id: string) => ({ buffer: (await buildProposal(d, id)).buffer })].entries()) {
      const { buffer } = await build(db, rfp_id);
      const zip = await JSZip.loadAsync(buffer);
      const xml = await zip.file("word/document.xml")!.async("string");
      // One word changed in the list: nothing in a style Signet does not keep.
      expect(xml).toMatch(/>(?:• )?Call</);
      zip.file("word/document.xml", xml.replace(/>(• )?Call</, `>$1Phone call ${n}<`));
      const edited = await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer: await zip.generateAsync({ type: "nodebuffer" }), actor_id: "nikki.parker" });
      expect(edited).toMatchObject({ ok: true, changed: 1, restyled: 0 });
      // Only a style set, no word changed: still said.
      zip.file("word/document.xml", xml.replace(/(<w:p>)(<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*<\/w:pPr>)?((?:(?!<\/w:p>)[\s\S])*?>MFA for every account\.<)/, (_m, p: string, pPr: string | undefined, rest: string) => `${p}${pPr ? pPr.replace(/<w:pStyle w:val="[^"]+"\/>/, "").replace("<w:pPr>", '<w:pPr><w:pStyle w:val="Quote"/>') : '<w:pPr><w:pStyle w:val="Quote"/></w:pPr>'}${rest}`));
      const restyled = await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer: await zip.generateAsync({ type: "nodebuffer" }), actor_id: "nikki.parker" });
      expect(restyled).toMatchObject({ ok: true, restyled: 1 });
    }
  });

  it("exports a library entry's own rows as a table and reads an unchanged file back as no change (D-278)", async () => {
    const { db } = seed();
    const body = "TSI served ChristianaCare.\n\nClient Name | ChristianaCare\nYears Served | 7 years";
    const legacy = db.insert(S.content_items).values({ title: "Reference", content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash("Reference", body), origin: "responsive_export" }).returning().get();
    const { buffer } = await libraryWorkingCopy(db, [legacy.content_item_id]);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    expect(xml).toContain("<w:tbl>");
    expect(await importEditedDocument(db, { rfp_id: null, file_name: "entry.docx", buffer, actor_id: "nikki.parker" })).toMatchObject({ ok: true, changed: 0 });
  });

  it("says when a new answer came back with a picture, on the page and on Ask's card alike (D-236)", async () => {
    const { db, rfp_id, q3 } = seed();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    const picture = await pastedPicture(buffer);
    // 4.03 had no answer: Word writes one over its placeholder, with a picture beside the words.
    const zip = await JSZip.loadAsync(buffer);
    let xml = await zip.file("word/document.xml")!.async("string");
    const tag = formatTag({ target_type: "response_item", target_id: q3.requirement_id, version: 0, mode: "w" });
    const at = xml.indexOf(tag);
    const content = xml.indexOf("<w:sdtContent>", at) + "<w:sdtContent>".length;
    const contentEnd = xml.indexOf("</w:sdtContent>", content);
    xml = `${xml.slice(0, at)}${xml.slice(at, content).replace("<w:showingPlcHdr/>", "")}<w:p><w:r><w:t>Sessions time out.</w:t></w:r>${picture}</w:p>${xml.slice(contentEnd)}`;
    zip.file("word/document.xml", xml);
    const file = await zip.generateAsync({ type: "nodebuffer" });

    const r = await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer: file, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, changed: 1, pictures: 0, pictures_left: 1 });
    if (!r.ok) throw new Error(r.message);
    // One line for the Upload edited copy and for Ask's card, which both say rfpCopyOutcome.
    expect((await rfpCopyOutcome(db, rfp_id, file, r)).message).toBe("1 answer changed, 2 unchanged. 1 answer in the file had a picture the app did not keep. Keep the Word file for it.");
  });

  it("says when a library entry came back with a picture, which an entry's upload does not keep (D-236)", async () => {
    const { db, entry } = seed();
    const { buffer } = await libraryWorkingCopy(db, [entry.content_item_id]);
    const picture = await pastedPicture(buffer);
    const file = await editInWord(buffer, [["Mail, phone and online.</w:t></w:r>", `Mail, phone and online.</w:t></w:r>${picture}`]]);
    expect((await readTaggedDocx(file)).items.find((i) => i.tag.target_id === entry.content_item_id)?.pictures).toHaveLength(1);
    const r = await importEditedDocument(db, { rfp_id: null, file_name: "entry.docx", buffer: file, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, unchanged: 1, changed: 0, pictures: 0, pictures_left: 1 });
    if (!r.ok) throw new Error(r.message);
    expect(libraryCopyOutcome(r).message).toBe("No entry changed, 1 unchanged. 1 entry in the file had a picture the app did not keep. Keep the Word file for it.");
    // Nothing left behind, nothing said.
    expect(libraryCopyOutcome({ ...r, pictures_left: 0 }).message).toBe("No entry changed, 1 unchanged.");
    expect(libraryCopyOutcome({ ...r, pictures_left: 2 }).message).toContain("2 entries in the file had a picture the app did not keep. Keep the Word file for those.");
  });

  it("carries bold, italic and bullets to Word and back unchanged (D-060)", async () => {
    const { db } = seed();
    const body = "We accept **mail**, *phone* and ***online*** payments.\n• ACH\n• Card\n\n1. First\n2. Second";
    const entry = db
      .insert(S.content_items)
      .values({ title: "Formatted", content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash("Formatted", body), origin: "responsive_export" })
      .returning()
      .get();
    const { buffer } = await libraryWorkingCopy(db, [entry.content_item_id]);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    expect(xml).toContain("<w:b/>");
    expect(xml).not.toContain("**");
    // D-280: each line is its own paragraph, never a line break (w:br). It reads back with a blank line after the
    // paragraph, which is the same answer: an unedited upload changes nothing.
    expect(xml).not.toContain("<w:br/>");
    const sameBody = body.replace("payments.\n", "payments.\n\n");
    const { items } = await readTaggedDocx(buffer);
    expect(items.find((i) => i.tag.target_id === entry.content_item_id)?.text).toBe(sameBody);
    expect(await importEditedDocument(db, { rfp_id: null, file_name: "entry.docx", buffer, actor_id: "nikki.parker" })).toMatchObject({ ok: true, unchanged: 1, changed: 0 });
    // Someone bolds a word in Word: it comes back as marks.
    const edited = await editInWord(buffer, [["<w:t xml:space=\"preserve\">, </w:t>", "<w:t xml:space=\"preserve\">, </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>now</w:t></w:r><w:r><w:t xml:space=\"preserve\"> </w:t>"]]);
    const back = (await readTaggedDocx(edited)).items.find((i) => i.tag.target_id === entry.content_item_id)?.text;
    expect(back).toBe(sameBody.replace("**mail**, ", "**mail**, **now** "));
  });

  it("refuses a file with no markers and one that is not a .docx", async () => {
    const { db, rfp_id } = seed();
    expect(await importEditedDocument(db, { rfp_id, file_name: "x.docx", buffer: Buffer.from("not a zip"), actor_id: "nikki.parker" })).toMatchObject({ ok: false });
    const zip = new JSZip();
    zip.file("word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Retyped</w:t></w:r></w:p></w:body></w:document>`);
    const plain = await zip.generateAsync({ type: "nodebuffer" });
    const r = await importEditedDocument(db, { rfp_id, file_name: "retyped.docx", buffer: plain, actor_id: "nikki.parker" });
    expect(r.ok).toBe(false);
    expect(db.select().from(S.document_imports).all()).toHaveLength(0);
  });
});
