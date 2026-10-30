import { execFileSync } from "node:child_process";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { exportApprovedDocx } from "@/lib/export/docx";
import { proposalBody } from "@/lib/export/proposal/build";
import { appWords } from "@/lib/export/word-extras";
import { answerDetail } from "./answers";
import { markOptions } from "./checkbox-actions";
import { documentOf } from "./document";

const JOANNA: Principal = { person_id: "p-joanna", actor_id: "joanna.c", role: "writer", via: "button", correlation_id: "c-1" };
const OREGON = "Are the percentages noted above less than those listed in the State of Oregon MSA? All ☐ None ☐ Some ☐";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "State of Oregon", issuer_name: "State of Oregon", lifecycle_state: "drafting" }).returning().get();
  const q = db
    .insert(requirements)
    .values({ rfp_id: rfp.rfp_id, ordinal: 0, category: "pricing", kind: "question", requirement_text: OREGON, normalized_requirement: "a", response_type: "checkbox", source_label: "17a" })
    .returning()
    .get();
  const prose = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 1, category: "general", kind: "question", requirement_text: "Describe your process.", normalized_requirement: "b", source_label: "18" }).returning().get();
  const mark = (options: string[], id = q.requirement_id) => markOptions(db, JOANNA, { rfp_id: rfp.rfp_id, requirement_id: id, options });
  const row = () => db.select().from(requirements).where(eq(requirements.requirement_id, q.requirement_id)).get()!;
  return { db, rfp_id: rfp.rfp_id, q, prose, mark, row };
}

describe("marking a Checkbox question's boxes (D-333)", () => {
  it("saves the marks by the option's words, in the question's order, and records who marked them", () => {
    const s = setup();
    expect(s.mark(["some", "None"])).toEqual({ ok: true, message: '17a marks "None", "Some".' });
    expect(s.row().options_chosen).toEqual(["None", "Some"]);
    const e = s.db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement.options_chosen_set")).get()!;
    expect(e).toMatchObject({ actor_id: "joanna.c", previous_state: null, new_state: "None, Some" });
    // The whole set each time, so unmarking every box clears it, and the same set again is no change.
    expect(s.mark(["None", "Some"]).message).toBe('17a already marks "None", "Some".');
    expect(s.mark([])).toEqual({ ok: true, message: "17a marks no box." });
    expect(s.row().options_chosen).toBeNull();
  });

  it("refuses a box the words don't have, and a question that isn't Checkbox", () => {
    const s = setup();
    expect(s.mark(["Most"])).toEqual({ ok: false, message: '17a has no box for "Most". Its boxes are "All", "None", "Some".' });
    expect(s.mark(["Yes"], s.prose.requirement_id).ok).toBe(false);
    expect(s.row().options_chosen).toBeNull();
  });

  it("keeps a mark whose box left the words until a person leaves it out", () => {
    const s = setup();
    s.mark(["Some"]);
    s.db.update(requirements).set({ requirement_text: "Less than the MSA? All ☐ None ☐" }).where(eq(requirements.requirement_id, s.q.requirement_id)).run();
    const boxes = answerDetail(s.db, s.rfp_id, s.q.requirement_id)!.requirement.boxes;
    expect(boxes).toEqual({ options: ["All", "None"], marked: [], gone: ["Some"] });
    // Marking another box keeps it; leaving it out clears it.
    expect(s.mark(["None", "Some"]).ok).toBe(true);
    expect(s.row().options_chosen).toEqual(["None", "Some"]);
    expect(s.mark(["None"]).ok).toBe(true);
    expect(s.row().options_chosen).toEqual(["None"]);
  });

  it("prints the marked box in the Document and in the buyer's Word response", () => {
    const s = setup();
    s.mark(["None"]);
    const marked = "Are the percentages noted above less than those listed in the State of Oregon MSA? All ☐ None ☒ Some ☐";
    const doc = documentOf(s.db, s.rfp_id, []).sections.flatMap((x) => x.blocks);
    expect(doc.some((b) => "question" in b && b.question === marked)).toBe(true);
    const body = proposalBody(s.db, s.rfp_id, "latest");
    expect(body.some((b) => b.kind === "question" && b.text === marked)).toBe(true);
  });

  it("makes a new Word file after a box is marked, never the one from before", async () => {
    const s = setup();
    const xml = (file: string) => execFileSync("unzip", ["-p", file, "word/document.xml"], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
    expect(xml(await exportApprovedDocx(s.db, s.rfp_id, "joanna.c", { reuse: true }))).not.toContain("\u2612");
    s.mark(["None"]);
    expect(xml(await exportApprovedDocx(s.db, s.rfp_id, "joanna.c", { reuse: true }))).toContain("None \u2612");
  });

  it("knows a marked question line in a working copy that comes back is the app's, not a person's", () => {
    const s = setup();
    s.mark(["Some"]);
    const rfp = s.db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, s.rfp_id)).get()!;
    const ours = appWords(s.db, rfp);
    expect(ours(`17a \u00b7 ${OREGON.replace(/Some \u2610/, "Some \u2612")}`)).toBe(true);
  });
});
