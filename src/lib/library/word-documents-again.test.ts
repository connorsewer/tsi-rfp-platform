import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { seedPeople } from "@/test/people";
import { content_items } from "@/lib/domain/schema";
import { makeResumeDocxFixture } from "@/lib/ingest/__fixtures__/make";
import { extractDocxText } from "@/lib/ingest/text/docx";
import { contentHash } from "@/lib/text/hash";
import { addLibraryDocument } from "./document-upload";
import { readWordDocumentsAgain } from "./word-documents-again";

const NOW = new Date("2026-12-17T12:00:00Z");

/** A resume as the reader before D-638 left it. */
async function oldResume(edited = false) {
  const db = openDb(":memory:");
  seedPeople(db, "writer.one");
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "word-again-"));
  const file = path.join(storeDir, "src", "Resume - BPO - Robin Example.docx");
  await makeResumeDocxFixture(file);
  const r = await addLibraryDocument(db, { file_name: path.basename(file), buffer: fs.readFileSync(file), actor_id: "writer.one", storeDir }, NOW);
  if (!r.ok) throw new Error(r.message);
  const oldBody = (await extractDocxText(file)).chunks.map((c) => c.text).join("\n\n");
  const row = db.select().from(content_items).where(eq(content_items.content_item_id, r.id)).get()!;
  db.update(content_items)
    .set({ content_text_or_reference: oldBody, content_hash: contentHash(row.title, oldBody), trust_status: "approved_trusted", metadata: edited ? { ...row.metadata, edited_in_app: { by: "writer.one" } } : row.metadata })
    .where(eq(content_items.content_item_id, r.id))
    .run();
  const body = () => db.select().from(content_items).where(eq(content_items.content_item_id, r.id)).get()!;
  return { db, storeDir, id: r.id, oldBody, body };
}

describe("readWordDocumentsAgain (D-638)", () => {
  it("writes nothing on a dry run, then keeps the table rows and bullets when applied", async () => {
    const { db, storeDir, id, oldBody, body } = await oldResume();
    const dry = await readWordDocumentsAgain(db, { apply: false, storeDir });
    expect(dry).toEqual([expect.objectContaining({ id, outcome: "changed", back_to_review: true })]);
    expect(body().content_text_or_reference).toBe(oldBody);
    expect(body().trust_status).toBe("approved_trusted");

    await readWordDocumentsAgain(db, { apply: true, storeDir });
    expect(body().content_text_or_reference).toContain("| Name \\| Title | Robin Example, Senior Customer Service Representative |");
    expect(body().content_text_or_reference).toContain("• Handles inbound calls<br>• Explains billing details");
    expect(body().trust_status).not.toBe("approved_trusted");

    expect(await readWordDocumentsAgain(db, { apply: true, storeDir })).toEqual([expect.objectContaining({ id, outcome: "same" })]);
  });

  it("leaves words a person edited in the app as they are", async () => {
    const { db, storeDir, id, oldBody, body } = await oldResume(true);
    expect(await readWordDocumentsAgain(db, { apply: true, storeDir })).toEqual([expect.objectContaining({ id, outcome: "edited" })]);
    expect(body().content_text_or_reference).toBe(oldBody);
  });
});
