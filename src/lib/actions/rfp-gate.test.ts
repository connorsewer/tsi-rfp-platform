import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { practice_rfps, rfp_opportunities } from "@/lib/domain/schema";
import { importExcelCopy } from "@/lib/export/excel-back";
import { importEditedDocument } from "@/lib/export/upload";
import { addFilesToRfp } from "@/lib/ingest/add-files";
import { continueChain, readyToStart } from "@/lib/chain/steps";
import { rfpRefusal } from "./rfp-gate";

/** D-612: every write that is not a registered act checks the RFP as an act does: someone else's practice RFP, and a closed one. */
function seed(state: string, practiceOf?: string) {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Gate", issuer_name: "Issuer", lifecycle_state: state as never }).returning().get().rfp_id;
  if (practiceOf) db.insert(practice_rfps).values({ rfp_id, actor_id: practiceOf }).run();
  return { db, rfp_id };
}

const file = { original_filename: "Addendum 2.pdf", buffer: Buffer.from("%PDF-1.4 not read") };
const CLOSED = /Nothing on this RFP changes: it is closed \(lost\)\..*reopen it/;
const MISSING = /that RFP cannot be found/;

describe("one RFP check for every write (D-612)", () => {
  it("refuses files added to someone else's practice RFP; a lost bid takes them, and the chain starts no read on it", async () => {
    const lost = seed("lost_closed");
    const added = await addFilesToRfp(lost.db, lost.rfp_id, { files: [file], note: "Debrief notes", added_by: "dana" });
    expect(added.added).toHaveLength(1);
    expect(readyToStart(lost.db, lost.rfp_id, "inventory")).toBe(false);
    expect(continueChain(lost.db, {} as never, lost.rfp_id, "files_added")).toBeNull();
    const theirs = seed("drafting", "someone.else");
    await expect(addFilesToRfp(theirs.db, theirs.rfp_id, { files: [file], note: "", added_by: "dana" })).rejects.toThrow(MISSING);
  });

  it("refuses an edited copy back from Word or Excel on a closed RFP", async () => {
    const { db, rfp_id } = seed("lost_closed");
    expect((await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer: Buffer.from("x"), actor_id: "dana" })).ok).toBe(false);
    expect(await importEditedDocument(db, { rfp_id, file_name: "copy.docx", buffer: Buffer.from("x"), actor_id: "dana" })).toMatchObject({ message: expect.stringMatching(CLOSED) });
    expect(await importExcelCopy(db, { rfp_id, file_name: "copy.xlsx", buffer: Buffer.from("x"), actor_id: "dana" })).toMatchObject({ ok: false, message: expect.stringMatching(CLOSED) });
  });

  it("lets an open RFP, and the person's own practice RFP, through", () => {
    const open = seed("drafting");
    expect(rfpRefusal(open.db, open.rfp_id, "dana")).toBeNull();
    const mine = seed("drafting", "dana");
    expect(rfpRefusal(mine.db, mine.rfp_id, "dana")).toBeNull();
    const lost = seed("lost_closed");
    expect(rfpRefusal(lost.db, lost.rfp_id, "dana", { closedOk: true })).toBeNull();
  });
});
