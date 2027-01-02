import { eq } from "drizzle-orm";
import JSZip from "jszip";
import { beforeEach, describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import { answer_comments, document_imports, people, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { importEditedDocument } from "@/lib/export/upload";
import { COMMENTS_LINE, answersWorkingCopy } from "@/lib/export/word";
import { appWords, readWordExtras } from "@/lib/export/word-extras";
import { addComment, replyToThread, resolveThread, threadsByQuestion, withdrawComment } from "./comments";
import { fromWordLine, wordKey } from "./word";
import { rfpCopyOutcome } from "@/lib/export/upload-lines";

const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c1" };
const neil: Principal = { person_id: "p-neil", actor_id: "neil.thomas", role: "writer", via: "button", correlation_id: "c2" };
const V1 = "TSI retains account data for the term.\n\nIt destroys it within 30 days of written instruction.";

let db: Db;
let rfp_id: string;
let q1: string;
let q2: string;

beforeEach(() => {
  db = openDb(":memory:");
  rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Retention", issuer_name: "Lakeview County", line_of_business: "ARM", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const req = (label: string, ordinal: number) => db.insert(requirements).values({ rfp_id, ordinal, requirement_text: `Question ${label}`, normalized_requirement: label, category: "security", source_label: label }).returning().get().requirement_id;
  q1 = req("3.1", 0);
  q2 = req("3.2", 1);
  db.insert(people).values([{ person_id: "p-nikki", name: "Nikki Parker" }, { person_id: "p-neil", name: "Neil Thomas" }]).run();
  db.insert(response_items).values({ rfp_id, requirement_id: q1, version: 1, response_text: V1, status: "drafted" }).run();
  db.insert(response_items).values({ rfp_id, requirement_id: q2, version: 1, response_text: "MFA for every account.", status: "drafted" }).run();
});

const item = (requirement_id: string) => db.select().from(response_items).where(eq(response_items.requirement_id, requirement_id)).get()!.response_item_id;
const said = (r: { ok: boolean; comment_id?: string }) => {
  expect(r.ok).toBe(true);
  return r.comment_id!;
};
const rows = () => db.select().from(answer_comments).all();
const row = (comment_id: string) => db.select().from(answer_comments).where(eq(answer_comments.comment_id, comment_id)).get()!;

async function parts(buffer: Buffer) {
  const zip = await JSZip.loadAsync(buffer);
  return { zip, doc: await zip.file("word/document.xml")!.async("string"), comments: (await zip.file("word/comments.xml")?.async("string")) ?? "", ext: (await zip.file("word/commentsExtended.xml")?.async("string")) ?? "" };
}

/** Plays a person in Word: comments added to comments.xml, thread links and "done" in commentsExtended.xml, ranges in the document. */
async function inWord(
  buffer: Buffer,
  edit: {
    add?: Array<{ id: number; key: string; author: string; date: string; text: string; parent?: string; around?: string }>;
    done?: string[];
    retext?: [string, string];
  },
): Promise<Buffer> {
  const { zip, doc, comments, ext } = await parts(buffer);
  let d = doc;
  let c = comments || `<?xml version="1.0"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"></w:comments>`;
  let x = ext;
  if (!x) {
    // Word gives every comment a paragraph id on save, and lists each in commentsExtended.xml.
    c = c.replace(/<w:comment w:id="(\d+)"([^>]*)><w:p>/g, (_m, id: string, rest: string) => `<w:comment w:id="${id}"${rest}><w:p w14:paraId="7E0000${id.padStart(2, "0")}">`);
    const keys = [...c.matchAll(/w14:paraId="([0-9A-F]{8})"/g)].map((m) => m[1]);
    x = `<?xml version="1.0"?><w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">${keys.map((k) => `<w15:commentEx w15:paraId="${k}"/>`).join("")}</w15:commentsEx>`;
  }
  for (const a of edit.add ?? []) {
    c = c.replace("</w:comments>", `<w:comment w:id="${a.id}" w:author="${a.author}" w:date="${a.date}"><w:p w14:paraId="${a.key}"><w:r><w:t>${a.text}</w:t></w:r></w:p></w:comment></w:comments>`);
    x = x.replace("</w15:commentsEx>", `<w15:commentEx w15:paraId="${a.key}"${a.parent ? ` w15:paraIdParent="${a.parent}"` : ""}/></w15:commentsEx>`);
    if (a.around) {
      expect(d).toContain(a.around);
      d = d.replace(a.around, `</w:t></w:r><w:commentRangeStart w:id="${a.id}"/><w:r><w:t xml:space="preserve">${a.around}</w:t></w:r><w:commentRangeEnd w:id="${a.id}"/><w:r><w:t xml:space="preserve">`);
    } else if (a.parent) {
      // A reply in Word marks the same words as the comment it answers.
      const parentId = new RegExp(`<w:comment w:id="(\\d+)"[^>]*>(?:(?!</w:comment>)[\\s\\S])*w14:paraId="${a.parent}"`).exec(c)?.[1];
      expect(parentId).toBeDefined();
      d = d.replace(`<w:commentRangeStart w:id="${parentId}"/>`, `<w:commentRangeStart w:id="${parentId}"/><w:commentRangeStart w:id="${a.id}"/>`);
      d = d.replace(`<w:commentRangeEnd w:id="${parentId}"/>`, `<w:commentRangeEnd w:id="${parentId}"/><w:commentRangeEnd w:id="${a.id}"/>`);
    }
  }
  for (const key of edit.done ?? []) x = x.replace(`w15:paraId="${key}"`, `w15:paraId="${key}" w15:done="1"`);
  if (edit.retext) {
    expect(c).toContain(edit.retext[0]);
    c = c.replace(edit.retext[0], edit.retext[1]);
  }
  zip.file("word/document.xml", d);
  zip.file("word/comments.xml", c);
  if (!ext) {
    // A file whose comments had no replies gets the part as Word would add it.
    zip.file("word/commentsExtended.xml", x);
    const types = await zip.file("[Content_Types].xml")!.async("string");
    zip.file("[Content_Types].xml", types.replace("</Types>", `<Override ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml" PartName="/word/commentsExtended.xml"/></Types>`));
  } else zip.file("word/commentsExtended.xml", x);
  return zip.generateAsync({ type: "nodebuffer" });
}

const upload = (buffer: Buffer, now = new Date()) => importEditedDocument(db, { rfp_id, file_name: "back.docx", buffer, actor_id: "neil.thomas", now });

describe("comments out to Word", () => {
  it("sends every open thread as Word comments under their authors, on their words, with replies threaded", async () => {
    const root = said(addComment(db, nikki, { rfp_id, requirement_id: q1, response_item_id: item(q1), quote: "within 30 days", body: "Ryan, is 30 days still right?" }));
    const reply = said(replyToThread(db, neil, { rfp_id, thread_id: root, body: "Yes, per the 2026 policy." }));
    const whole = said(addComment(db, neil, { rfp_id, requirement_id: q2, body: "Lead with the 24/7 desk." }));
    const done = said(addComment(db, nikki, { rfp_id, requirement_id: q2, response_item_id: item(q2), quote: "every account", body: "Settled." }));
    resolveThread(db, nikki, { rfp_id, thread_id: done });
    const gone = said(addComment(db, nikki, { rfp_id, requirement_id: q2, body: "Never mind." }));
    withdrawComment(db, nikki, { rfp_id, comment_id: gone });

    const copy = await answersWorkingCopy(db, rfp_id);
    expect(copy.comments).toBe(3);
    const { doc, comments, ext } = await parts(copy.buffer);
    expect(doc).toContain(COMMENTS_LINE.replace("'", "&apos;"));
    // Resolved threads stay home; withdrawn comments never travel.
    expect(comments).not.toContain("Settled.");
    expect(comments).not.toContain("Never mind.");
    expect(comments).toContain(`w:author="Nikki Parker"`);
    expect(comments).toContain(`w:initials="NP"`);
    expect(comments).toContain(`w14:paraId="${wordKey(root)}"`);
    expect(ext).toContain(`w15:paraId="${wordKey(reply)}" w15:paraIdParent="${wordKey(root)}"`);
    expect(comments).toContain(`w14:paraId="${wordKey(whole)}"`);
    // The root and its reply mark the quoted words inside the box, not the whole paragraph.
    const box = doc.slice(doc.indexOf("tsi:r:" + q1));
    expect(box.indexOf('<w:commentRangeStart w:id="0"/>')).toBeGreaterThan(0);
    expect(box).toMatch(/<w:commentRangeStart w:id="0"\/><w:commentRangeStart w:id="1"\/><w:r>(?:(?!<\/w:r>).)*<w:t xml:space="preserve">within 30 days<\/w:t><\/w:r><w:commentRangeEnd w:id="0"\/>/);

    // A copy that comes back as it went out changes nothing.
    const extras = await readWordExtras(copy.buffer, appWords(db, db.select().from(rfp_opportunities).get()!));
    expect(extras.loose).toEqual([]);
    expect(extras.comments.map((c) => [c.key, c.parent, c.on, c.words])).toEqual([
      [wordKey(root), null, q1, "within 30 days"],
      [wordKey(reply), wordKey(root), q1, "within 30 days"],
      [wordKey(whole), null, q2, null],
    ]);
    const before = rows();
    const r = await upload(copy.buffer);
    expect(r).toMatchObject({ ok: true, comments: { replies: 0, added: 0, edited: 0, resolved: 0, kept_open: 0 } });
    expect(rows()).toEqual(before);
  });

  it("puts a thread whose words are gone, or span two paragraphs, on the question line", async () => {
    said(addComment(db, nikki, { rfp_id, requirement_id: q1, response_item_id: item(q1), quote: "for the term.\n\nIt destroys", body: "Two paragraphs." }));
    const copy = await answersWorkingCopy(db, rfp_id);
    const { doc } = await parts(copy.buffer);
    expect(doc.indexOf('<w:commentRangeStart w:id="0"/>')).toBeLessThan(doc.indexOf("tsi:r:" + q1));
    const extras = await readWordExtras(copy.buffer, () => true);
    expect(extras.comments[0]).toMatchObject({ on: q1, words: null });
  });

  it("leaves the cover line out when nothing travels", async () => {
    const { doc } = await parts((await answersWorkingCopy(db, rfp_id)).buffer);
    expect(doc).not.toContain("Comments from the team");
  });
});

describe("comments back from Word", () => {
  it("lands replies, new comments, edits and resolves on the threads, once", async () => {
    const root = said(addComment(db, nikki, { rfp_id, requirement_id: q1, response_item_id: item(q1), quote: "within 30 days", body: "Ryan, is 30 days still right?" }));
    // The uploader's own comment: their edit in Word is an edit.
    const other = said(addComment(db, neil, { rfp_id, requirement_id: q2, body: "Name the vendor." }));
    const copy = await answersWorkingCopy(db, rfp_id);
    const back = await inWord(copy.buffer, {
      add: [
        { id: 20, key: "1A2B3C4D", author: "Ryan Cole", date: "2026-10-14T15:00:00Z", text: "Yes, 30 days.", parent: wordKey(root) },
        { id: 21, key: "2B3C4D5E", author: "Ryan Cole", date: "2026-10-14T15:01:00Z", text: "Say MFA covers admins too.", around: "MFA for every account." },
      ],
      done: [wordKey(root)],
      retext: ["Name the vendor.", "Name the vendor and the region."],
    });
    const now = new Date("2026-10-14T16:00:00Z");
    const r = await upload(back, now);
    expect(r).toMatchObject({ ok: true, comments: { replies: 1, added: 1, edited: 1, resolved: 1, kept_open: 0 } });
    expect(fromWordLine(r.ok ? r.comments : null)).toBe("4 comments came back: 1 reply, 1 new, 1 edited, 1 resolved in Word");
    // Only comments came back, so the link opens All, where they show (D-658).
    if (r.ok) expect((await rfpCopyOutcome(db, rfp_id, back, r)).href).toBe(`/rfps/${rfp_id}/drafting/document?show=all`);

    const thread = threadsByQuestion(db, rfp_id, ["p-nikki"]).get(q1)![0];
    expect(thread.comments.map((c) => [c.author, c.body])).toEqual([
      ["Nikki Parker", "Ryan, is 30 days still right?"],
      ["Ryan Cole", "Yes, 30 days."],
    ]);
    expect(row(root)).toMatchObject({ state: "resolved", resolved_by: "neil.thomas", resolved_note: "Resolved in Word, recorded by Neil Thomas" });
    const added = rows().find((c) => c.body === "Say MFA covers admins too.")!;
    expect(added).toMatchObject({ requirement_id: q2, via: "word", author_id: null, author_name: "Ryan Cole", anchor_quote: "MFA for every account.", anchor_version: 1, anchor_start: 0, created_at: "2026-10-14T15:01:00.000Z" });
    expect(row(other)).toMatchObject({ body: "Name the vendor and the region." });
    expect(row(other).history).toEqual([{ body: "Name the vendor.", by: "neil.thomas", at: now.toISOString() }]);
    const imp = db.select().from(document_imports).get()!;
    expect(imp.summary.comments).toEqual({ replies: 1, added: 1, edited: 1, resolved: 1, kept_open: 0 });
    const evs = db.select().from(workflow_events).all().filter((e) => e.correlation_id === `import-${imp.document_import_id}` && e.event_type.startsWith("comment."));
    expect(evs.map((e) => e.event_type).sort()).toEqual(["comment.added", "comment.edited", "comment.replied", "comment.resolved"]);
    expect(evs.every((e) => e.actor_id === "neil.thomas" && (e.metadata as { source: string }).source === "word")).toBe(true);

    // The same file again adds nothing.
    const count = rows().length;
    const again = await upload(back, new Date("2026-10-14T17:00:00Z"));
    expect(again).toMatchObject({ ok: true, comments: { replies: 0, added: 0, edited: 0, resolved: 0, kept_open: 0 } });
    expect(rows()).toHaveLength(count);
  });

  it("never rewrites someone else's comment: their changed words come back as a reply under the Word author", async () => {
    const root = said(addComment(db, nikki, { rfp_id, requirement_id: q1, body: "Check the term." }));
    const copy = await answersWorkingCopy(db, rfp_id);
    const back = await inWord(copy.buffer, { retext: ["Check the term.", "Check the term. It is 60 days now."] });
    const r = await upload(back, new Date("2026-10-14T16:00:00Z"));
    expect(r).toMatchObject({ ok: true, comments: { replies: 1, edited: 0 } });
    expect(row(root)).toMatchObject({ body: "Check the term.", history: [] });
    const replies = rows().filter((c) => c.thread_id === root && c.comment_id !== root);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ body: "Check the term. It is 60 days now.", author_id: null, author_name: "Nikki Parker", via: "word" });
    // The same file again adds nothing.
    await upload(back, new Date("2026-10-14T17:00:00Z"));
    expect(rows().filter((c) => c.thread_id === root)).toHaveLength(2);
  });

  it("keeps a thread open when someone answered in the app after the file's last word on it", async () => {
    const root = said(addComment(db, nikki, { rfp_id, requirement_id: q1, body: "Check the term." }));
    const copy = await answersWorkingCopy(db, rfp_id);
    db.update(answer_comments).set({ created_at: "2026-10-14T09:00:00.000Z" }).where(eq(answer_comments.comment_id, root)).run();
    const later = said(replyToThread(db, neil, { rfp_id, thread_id: root, body: "Term changed today." }));
    db.update(answer_comments).set({ created_at: "2026-10-14T12:00:00.000Z" }).where(eq(answer_comments.comment_id, later)).run();
    // Word's date for the root is when it was written: before the app reply.
    const back = await inWord(copy.buffer, { done: [wordKey(root)] });
    const xml = await (await JSZip.loadAsync(back)).file("word/comments.xml")!.async("string");
    const fixed = await JSZip.loadAsync(back);
    fixed.file("word/comments.xml", xml.replace(/w:date="[^"]*"/, 'w:date="2026-10-14T09:00:00Z"'));
    const r = await upload(await fixed.generateAsync({ type: "nodebuffer" }), new Date("2026-10-14T13:00:00Z"));
    expect(r).toMatchObject({ ok: true, comments: { resolved: 0, kept_open: 1 } });
    expect(row(root).state).toBe("open");
  });

  it("opens a thread resolved in the app when a reply comes back in Word", async () => {
    const root = said(addComment(db, nikki, { rfp_id, requirement_id: q1, body: "Check the term." }));
    const copy = await answersWorkingCopy(db, rfp_id);
    resolveThread(db, nikki, { rfp_id, thread_id: root });
    const back = await inWord(copy.buffer, { add: [{ id: 30, key: "3C4D5E6F", author: "Ryan Cole", date: "2026-10-14T15:00:00Z", text: "Not settled: legal wants 60.", parent: wordKey(root) }] });
    const r = await upload(back, new Date("2026-10-14T16:00:00Z"));
    expect(r).toMatchObject({ ok: true, comments: { replies: 1 } });
    expect(row(root)).toMatchObject({ state: "open", resolved_by: null });
  });

  it("brings back a reply to the app's own note as a new thread, and leaves a library upload's comments alone", async () => {
    const copy = await answersWorkingCopy(db, rfp_id, { notes: new Map([[q1, ["No source backs this."]]]) });
    const { comments } = await parts(copy.buffer);
    const noteKey = /w14:paraId="([0-9A-F]{8})"/.exec(comments)?.[1] ?? "7E000000";
    const back = await inWord(copy.buffer, { add: [{ id: 40, key: "4D5E6F70", author: "Ryan Cole", date: "2026-10-14T15:00:00Z", text: "Source is the 2026 policy.", parent: noteKey }] });
    const r = await upload(back, new Date("2026-10-14T16:00:00Z"));
    expect(r).toMatchObject({ ok: true, comments: { added: 1 } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ requirement_id: q1, body: "Source is the 2026 policy.", anchor_quote: "" });
  });
});
