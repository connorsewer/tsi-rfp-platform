import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import { moveTrustStatus } from "@/lib/domain/trust";
import { content_items, people, workflow_events } from "@/lib/domain/schema";
import { addLibraryDocument } from "./document-upload";
import { undoDocumentBatch } from "./document-batch-undo";

/** D-639. One press of Add a document with several files, and the one Undo that takes the press back. */

const NOW = new Date("2026-12-17T15:00:00Z");
const BATCH = "0b7c2a7e-5f0e-4d8e-9c55-3a1f6c2d9e10";
const SARAH: Principal = { person_id: "p-sarah", actor_id: "sarah.one", role: "writer", via: "button", correlation_id: "c-1" };
const txt = (s: string) => Buffer.from(s, "utf8");
function setup() {
  const db = openDb(":memory:");
  db.insert(people).values(["sarah.one", "neil.two", "nikki.three", "other.person"].map((person_id) => ({ person_id, name: person_id }))).run();
  return { db, storeDir: fs.mkdtempSync(path.join(os.tmpdir(), "batch-")) };
}
const ids = (db: Db) => db.select({ id: content_items.content_item_id }).from(content_items).all().map((r) => r.id).sort();

/** The page's press: one call per file, every call with the press's batch id. A failure never stops the rest. */
async function press(db: Db, storeDir: string, files: Array<[string, string]>, actor_id = SARAH.actor_id) {
  const out = [];
  for (const [file_name, body] of files) out.push(await addLibraryDocument(db, { file_name, buffer: txt(body), actor_id, upload_batch: BATCH, storeDir }, NOW));
  return out;
}

describe("several documents in one press, and its Undo", () => {
  it("adds the new file, points at the copy already there, refuses the bad one, and Undo takes out only what the press added", async () => {
    const { db, storeDir } = setup();
    const earlier = await addLibraryDocument(db, { file_name: "W9 TSI 2026.txt", buffer: txt("W-9 form"), actor_id: "neil.two", storeDir }, NOW);
    if (!earlier.ok) throw new Error(earlier.message);

    const [added, again, bad] = await press(db, storeDir, [
      ["Resume - BPO - Jane Doe.txt", "Jane Doe. Senior customer service representative."],
      ["copy of w9.txt", "W-9 form"],
      ["setup.exe", "x"],
    ]);
    expect(added).toMatchObject({ ok: true });
    expect(again).toMatchObject({ ok: true, duplicate: true, id: earlier.id });
    expect(bad).toMatchObject({ ok: false });
    expect(ids(db)).toEqual([earlier.id, added!.ok ? added!.id : ""].sort());

    const back = undoDocumentBatch(db, SARAH, { batch_id: BATCH });
    expect(back).toMatchObject({ ok: true, back: 1, kept: 0, message: "Took 1 document back out of the library." });
    expect(ids(db)).toEqual([earlier.id]);
    // The earlier copy keeps its file; a reversing event names the add it took back.
    expect(fs.readdirSync(storeDir).length).toBeGreaterThan(0);
    const reversal = db.select().from(workflow_events).where(eq(workflow_events.event_type, "content.deleted")).all();
    expect(reversal).toHaveLength(1);
    expect(reversal[0]!.metadata).toMatchObject({ reverses: expect.any(String), undoes_turn: BATCH });
    expect(reversal[0]!.metadata.origin).toBeUndefined();

    expect(undoDocumentBatch(db, SARAH, { batch_id: BATCH })).toMatchObject({ ok: false, message: "That change was already undone." });
    // Adding the same file again after Undo adds it again.
    const [readded] = await press(db, storeDir, [["Resume - BPO - Jane Doe.txt", "Jane Doe. Senior customer service representative."]]);
    expect(readded).toMatchObject({ ok: true });
    expect(readded!.ok && "duplicate" in readded! && readded.duplicate).toBeFalsy();
  });

  it("keeps a document someone has approved since, and says why", async () => {
    const { db, storeDir } = setup();
    const [a, b] = await press(db, storeDir, [
      ["Resume - DebtNext - John Roe.txt", "John Roe resume"],
      ["Bio - Mary Poe.txt", "Mary Poe bio"],
    ]);
    if (!a?.ok || !b?.ok) throw new Error("not added");
    moveTrustStatus(db, { content_item_id: a.id, to: "approved_trusted", actor_id: "nikki.three", actor_type: "user", note: "Checked.", correlation_id: "approve-1" });
    expect(undoDocumentBatch(db, SARAH, { batch_id: BATCH })).toMatchObject({ ok: true, back: 1, kept: 1, message: "Took 1 document back out of the library. 1 stays: it has had a trust decision." });
    expect(ids(db)).toEqual([a.id]);
  });

  it("takes back only the presser's own adds", async () => {
    const { db, storeDir } = setup();
    await press(db, storeDir, [["Policy A.txt", "policy a"]], "other.person");
    expect(undoDocumentBatch(db, SARAH, { batch_id: BATCH })).toMatchObject({ ok: false, message: "Nothing in that change can be undone here." });
    expect(undoDocumentBatch(db, SARAH, { batch_id: "not-a-batch" })).toMatchObject({ ok: false });
    expect(ids(db)).toHaveLength(1);
  });
});
