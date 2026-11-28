import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { rfp_opportunities } from "@/lib/domain/schema";
import { copyOutSinceBack } from "./copy-out";

function event(db: Db, rfp_id: string, event_type: "export.word_downloaded" | "export.xlsx_working_copy" | "document_import.uploaded" | "export.docx_created", metadata: Record<string, unknown> = {}) {
  recordEvent(db, { rfp_id, event_type, actor_type: "user", actor_id: "joana.writer", correlation_id: `t-${rfp_id}`, metadata });
}

describe("copyOutSinceBack (D-566)", () => {
  it("is true while a Word or Excel working copy is out, and false once a copy comes back", () => {
    const db = openDb(":memory:");
    const { rfp_id } = db.insert(rfp_opportunities).values({ rfp_name: "PECO collections", issuer_name: "PECO", line_of_business: "ARM" }).returning().get();
    expect(copyOutSinceBack(db, rfp_id)).toBe(false);
    event(db, rfp_id, "export.word_downloaded");
    expect(copyOutSinceBack(db, rfp_id)).toBe(true);
    event(db, rfp_id, "document_import.uploaded");
    expect(copyOutSinceBack(db, rfp_id)).toBe(false);
    event(db, rfp_id, "export.xlsx_working_copy");
    expect(copyOutSinceBack(db, rfp_id)).toBe(true);
  });

  it("does not count the buyer's copy or the portal copy, which are made to send, not to edit", () => {
    const db = openDb(":memory:");
    const { rfp_id } = db.insert(rfp_opportunities).values({ rfp_name: "PECO collections", issuer_name: "PECO", line_of_business: "ARM" }).returning().get();
    event(db, rfp_id, "export.docx_created");
    event(db, rfp_id, "export.word_downloaded", { copy: "portal" });
    expect(copyOutSinceBack(db, rfp_id)).toBe(false);
  });
});
