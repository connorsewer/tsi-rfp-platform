import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { answersWorkingCopy } from "./word";
import { appWords, readWordExtras } from "./word-extras";

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI RFP", issuer_name: "SGI", line_of_business: "TSI_CANADA" }).returning().get();
  const req = (label: string, ordinal: number, kind: "question" | "heading" = "question", text = `Question ${label}`) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, kind, requirement_text: text, normalized_requirement: label, category: "security", source_label: label }).returning().get();
  req("3", 0, "heading", "Security");
  const q1 = req("3.1", 1), q2 = req("3.2", 2);
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q1.requirement_id, version: 1, response_text: "We encrypt data at rest." }).run();
  return { db, rfp, q1, q2 };
}

/** Plays a person in Word: a comment on the first answer's words, and a paragraph typed between two boxes. */
async function annotate(buffer: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  let xml = await zip.file("word/document.xml")!.async("string");
  xml = xml.replace("We encrypt data at rest.", `We encrypt data at rest.</w:t></w:r><w:commentRangeStart w:id="7"/><w:r><w:t>`);
  const end = xml.indexOf("</w:sdt>") + "</w:sdt>".length;
  xml = `${xml.slice(0, end)}<w:p><w:r><w:t>Note for Nikki: mention the Hartford migration.</w:t></w:r></w:p>${xml.slice(end)}`;
  zip.file("word/document.xml", xml);
  const comments = (await zip.file("word/comments.xml")?.async("string")) ?? `<?xml version="1.0"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></w:comments>`;
  zip.file("word/comments.xml", comments.replace("</w:comments>", `<w:comment w:id="7" w:author="Neil Ortiz"><w:p><w:r><w:t>Say which algorithm.</w:t></w:r></w:p></w:comment></w:comments>`));
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("what else a working copy brings back", () => {
  it("reads a person's comment on the answer it marks, and words typed outside the boxes after the answer they follow", async () => {
    const { db, rfp, q1 } = seed();
    const copy = await answersWorkingCopy(db, rfp.rfp_id, { notes: new Map([[q1.requirement_id, ["No source backs this."]]]) });
    const extras = await readWordExtras(await annotate(copy.buffer), appWords(db, rfp));
    // The app's own note went out with the file; it isn't news coming back.
    expect(extras.comments).toEqual([{ key: null, parent: null, done: false, author: "Neil Ortiz", date: null, text: "Say which algorithm.", on: q1.requirement_id, words: null }]);
    expect(extras.loose).toEqual([{ text: "Note for Nikki: mention the Hartford migration.", after: q1.requirement_id }]);
  });

  it("finds nothing in a copy that comes back as it went out: the cover, headings and question lines are the app's", async () => {
    const { db, rfp } = seed();
    const copy = await answersWorkingCopy(db, rfp.rfp_id, {});
    expect(await readWordExtras(copy.buffer, appWords(db, rfp))).toEqual({ comments: [], loose: [] });
  });
});
