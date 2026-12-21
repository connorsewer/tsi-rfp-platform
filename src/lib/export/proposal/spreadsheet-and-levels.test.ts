import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { REVERSERS } from "@/lib/actions/reversers";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import {
  document_passages,
  package_items,
  people,
  requirements,
  rfp_opportunities,
  workflow_events,
} from "@/lib/domain/schema";
import {
  changeRequirementKinds,
  changeRequirementKindsEach,
  editRequirement,
} from "@/lib/extract/edit";
import { unmarkKinds } from "@/lib/extract/requirement-undo";
import { setDestination } from "@/lib/extract/destinations";
import { proposalBody } from "./build";
import type { BodyItem } from "./fill";

/**
 * D-587. An RFP shaped like the one that broke: a buyer's workbook (numbered 3.01 to 3.07, with a File upload
 * row) beside the Word document (3 Response Parts, empty, then 3.2 About the Firm and its questions).
 */

const DANA = "dana.writer";
const BY: Principal = {
  person_id: "p-dana",
  actor_id: DANA,
  role: "writer",
  via: "button",
  correlation_id: "c-1",
};

function setup() {
  const db = openDb(":memory:");
  db.insert(people)
    .values({ person_id: DANA, name: "Dana Writer" })
    .onConflictDoNothing()
    .run();
  const rfp_id = db
    .insert(rfp_opportunities)
    .values({
      rfp_name: "Northwind Clinics Collections",
      issuer_name: "Northwind Clinics",
      lifecycle_state: "drafting",
    })
    .returning()
    .get().rfp_id;
  const file = (name: string) =>
    db
      .insert(package_items)
      .values({
        rfp_id,
        source_type: "manual_upload",
        original_filename: name,
        normalized_display_name: name,
        captured_by: DANA,
        storage_reference: `unused/${name}`,
        document_type: "solicitation",
      })
      .returning()
      .get().package_item_id;
  const sheet = file("Supplier Sheet.xlsx");
  const word = file("Solicitation.docx");
  let n = 0;
  const row = (
    from: string,
    kind: "question" | "heading" | "lead_in" | "boilerplate",
    label: string | null,
    text: string,
    extra: Partial<typeof requirements.$inferInsert> = {},
  ) => {
    const passage_id = randomUUID();
    db.insert(document_passages)
      .values({
        passage_id,
        package_item_id: from,
        rfp_id,
        ordinal: n,
        shape: "paragraph",
        text,
        label,
        page: 1,
        locator: "page 1",
        anchor: [],
        style: {},
        char_count: text.length,
      })
      .run();
    return db
      .insert(requirements)
      .values({
        rfp_id,
        ordinal: n++,
        category: "general",
        kind,
        heading_level: kind === "heading" ? 1 : null,
        requirement_text: text,
        normalized_requirement: text,
        mandatory_level: "mandatory",
        passage_ids: [passage_id],
        source_reference_ids: [],
        source_label: label,
        ...extra,
      })
      .returning()
      .get();
  };
  row(sheet, "heading", "Section 1", "How to Respond");
  const upload = row(
    sheet,
    "question",
    null,
    "=A8+0.01\tSign and upload the supplier consent form.",
    {
      response_type: "file_upload",
      answer_slot: { sheet: "Supplier Sheet", cell: "D9" },
    },
  );
  row(sheet, "heading", "3.0", "Data Safety");
  const sheetRows = ["3.01", "3.02", "3.03", "3.07"].map((l) =>
    row(sheet, "question", l, `Sheet question ${l}.`, {
      answer_slot: { sheet: "Supplier Sheet", cell: `D${l}` },
    }),
  );
  for (const q of sheetRows)
    setDestination(
      db,
      { ...BY, actor_id: "extract.placeSet", via: "task" },
      { rfp_id, requirement_id: q.requirement_id, destination: "spreadsheet" },
    );
  // The Word document as it was read: 3 with only 3.1's list of what to send under it, then 3.2 (a person
  // chose Heading 1 on it before D-587, so it reads 1 with no mark) and its siblings 3.3 to 3.7 at level 2,
  // an unnumbered heading inside 3.6, and 4 with words only.
  const three = row(word, "heading", "3", "Response Parts");
  const deliverables = row(word, "heading", "3.1", "What to Send", {
    heading_level: 2,
  });
  row(word, "lead_in", null, "The proposal must include the following:");
  row(word, "boilerplate", "1", "Title Page");
  row(word, "boilerplate", "2", "Summary");
  const overview = row(word, "heading", "3.2", "About the Firm", {
    heading_level: 1,
  });
  const q1 = row(word, "question", "3.2.1", "Give your firm's address.");
  const continuity = row(word, "heading", "3.3", "Backup Plans", {
    heading_level: 2,
  });
  row(word, "boilerplate", null, "The partner must keep work going.");
  const q2 = row(word, "question", "3.3.1", "Describe each office.");
  row(word, "heading", "3.4", "Service Levels", { heading_level: 2 });
  row(word, "question", "3.4.1", "List your service levels.");
  row(word, "heading", "3.5", "Start Up", { heading_level: 2 });
  row(word, "question", "3.5.1", "Describe the first month.");
  row(word, "heading", "3.6", "Fees", { heading_level: 2 });
  row(word, "boilerplate", null, "The buyer wants fair fees.");
  row(word, "heading", null, "Fee Model Rules", { heading_level: 2 });
  row(word, "question", "3.6.1", "Give your fee model.");
  row(word, "heading", "3.7", "Rebates", { heading_level: 2 });
  row(word, "question", "3.7.1", "Describe any rebate.");
  row(word, "heading", "4", "Volumes");
  row(word, "boilerplate", null, "Work starts in three markets.");
  return { db, rfp_id, upload, three, deliverables, overview, q1, continuity, q2 };
}

const shape = (body: BodyItem[]) =>
  body.map((b) =>
    b.kind === "heading"
      ? `H${b.level} ${b.text}`
      : `${b.kind === "form" ? "FORM" : "Q"} ${"label" in b ? b.label : ""}`,
  );

describe("the branded proposal of an RFP with a buyer's workbook (D-587)", () => {
  it("leaves out the workbook's File upload row, its headings and its formula number", () => {
    const s = setup();
    const body = shape(proposalBody(s.db, s.rfp_id, "latest"));
    expect(
      body.some(
        (b) => b.includes("How to Respond") || b.includes("Data Safety"),
      ),
    ).toBe(false);
    expect(
      proposalBody(s.db, s.rfp_id, "latest").some(
        (b) => b.kind === "question" && b.id === s.upload.requirement_id,
      ),
    ).toBe(false);
  });

  it("prints the Word heading 3.2 as 3.2, never 3.20, though the workbook numbers 3.01 to 3.07", () => {
    const s = setup();
    const body = shape(proposalBody(s.db, s.rfp_id, "latest"));
    expect(body).toContain("Q 3.2.1");
    expect(
      proposalBody(s.db, s.rfp_id, "latest").find(
        (b) => b.kind === "heading" && b.id === s.overview.requirement_id,
      ),
    ).toMatchObject({ text: expect.stringMatching(/^3\.2\b(?!0)/) });
  });

  it("puts 3.2 under the empty 3 at level 2 while no person has set its level", () => {
    const s = setup();
    expect(shape(proposalBody(s.db, s.rfp_id, "latest")).slice(0, 5)).toEqual([
      "H1 3 Response Parts",
      "H2 3.2 About the Firm",
      "Q 3.2.1",
      "H2 3.3 Backup Plans",
      "Q 3.3.1",
    ]);
  });

  it("prints 3.2 at the level 1 a writer set, with its sibling beside it and no empty 3 above", () => {
    const s = setup();
    // The level already reads 1: saving it unchanged confirms it.
    expect(
      editRequirement(s.db, {
        rfp_id: s.rfp_id,
        requirement_id: s.overview.requirement_id,
        actor_id: DANA,
        via: "button",
        text: s.overview.requirement_text,
        label: s.overview.source_label,
        mandatory_level: s.overview.mandatory_level,
        kind: "heading",
        heading_level: 1,
      }).ok,
    ).toBe(true);
    // Only 3.2 is set. Its numbered siblings 3.3 to 3.7 follow it to level 1, the heading inside 3.6 stays
    // under it, and 3, 3.1 and 4 print nothing, as nothing under them prints.
    expect(shape(proposalBody(s.db, s.rfp_id, "latest"))).toEqual([
      "H1 3.2 About the Firm",
      "Q 3.2.1",
      "H1 3.3 Backup Plans",
      "Q 3.3.1",
      "H1 3.4 Service Levels",
      "Q 3.4.1",
      "H1 3.5 Start Up",
      "Q 3.5.1",
      "H1 3.6 Fees",
      "H2 Fee Model Rules",
      "Q 3.6.1",
      "H1 3.7 Rebates",
      "Q 3.7.1",
    ]);
  });

  it("goes back to the guess when the confirm is undone", () => {
    const s = setup();
    editRequirement(s.db, {
      rfp_id: s.rfp_id,
      requirement_id: s.overview.requirement_id,
      actor_id: DANA,
      via: "button",
      text: s.overview.requirement_text,
      label: s.overview.source_label,
      mandatory_level: s.overview.mandatory_level,
      kind: "heading",
      heading_level: 1,
    });
    const e = s.db
      .select()
      .from(workflow_events)
      .where(eq(workflow_events.event_type, "requirement.edited"))
      .all()
      .at(-1)!;
    expect(
      REVERSERS["requirement.edited"]!(s.db, e, {
        principal: BY,
        undoes_turn: "turn-1",
      }),
    ).toMatchObject({ ok: true });
    expect(
      s.db
        .select()
        .from(requirements)
        .where(eq(requirements.requirement_id, s.overview.requirement_id))
        .get()!.heading_level_by,
    ).toBeNull();
    expect(shape(proposalBody(s.db, s.rfp_id, "latest"))[0]).toBe(
      "H1 3 Response Parts",
    );
  });

  it("takes a level set by Mark as from a person, never from a task or an outside agent", () => {
    const s = setup();
    changeRequirementKinds(s.db, {
      rfp_id: s.rfp_id,
      requirement_ids: [s.overview.requirement_id],
      kind: "heading",
      heading_level: 1,
      actor_id: "extract.placeSettle",
      via: "task",
    });
    changeRequirementKinds(s.db, {
      rfp_id: s.rfp_id,
      requirement_ids: [s.overview.requirement_id],
      kind: "heading",
      heading_level: 1,
      actor_id: DANA,
      via: "mcp",
    });
    expect(
      s.db
        .select()
        .from(requirements)
        .where(eq(requirements.requirement_id, s.overview.requirement_id))
        .get()!.heading_level_by,
    ).toBeNull();
    const r = changeRequirementKinds(s.db, {
      rfp_id: s.rfp_id,
      requirement_ids: [s.overview.requirement_id],
      kind: "heading",
      heading_level: 1,
      actor_id: DANA,
      via: "button",
      level_chosen: true,
    });
    expect(r.ok).toBe(true);
    expect(shape(proposalBody(s.db, s.rfp_id, "latest"))[0]).toBe(
      "H1 3.2 About the Firm",
    );
  });

  it("does not mark a level when a person changes only a heading's words", () => {
    const s = setup();
    editRequirement(s.db, {
      rfp_id: s.rfp_id,
      requirement_id: s.overview.requirement_id,
      actor_id: DANA,
      via: "button",
      text: "About the Firm and Its Past",
      label: s.overview.source_label,
      mandatory_level: s.overview.mandatory_level,
      kind: "heading",
      heading_level: 1,
    });
    expect(
      s.db
        .select()
        .from(requirements)
        .where(eq(requirements.requirement_id, s.overview.requirement_id))
        .get()!.heading_level_by,
    ).toBeNull();
  });

  const markOf = (s: ReturnType<typeof setup>) =>
    s.db
      .select()
      .from(requirements)
      .where(eq(requirements.requirement_id, s.overview.requirement_id))
      .get()!.heading_level_by;

  it("never marks a level nobody chose: Mark as with no level picked, a kind settled from the reads, a press that makes headings at 1", () => {
    const s = setup();
    changeRequirementKinds(s.db, {
      rfp_id: s.rfp_id,
      requirement_ids: [s.overview.requirement_id],
      kind: "heading",
      heading_level: 1,
      actor_id: DANA,
      via: "button",
    });
    expect(markOf(s)).toBeNull();
    changeRequirementKindsEach(s.db, {
      rfp_id: s.rfp_id,
      marks: [{ kind: "heading", requirement_ids: [s.overview.requirement_id] }],
      actor_id: DANA,
      via: "button",
    });
    expect(markOf(s)).toBeNull();
    changeRequirementKinds(s.db, {
      rfp_id: s.rfp_id,
      requirement_ids: [s.overview.requirement_id],
      kind: "heading",
      heading_level: 1,
      actor_id: DANA,
      via: "task",
      level_chosen: true,
      as_signet: { correlation_id: "run-1" },
    });
    expect(markOf(s)).toBeNull();
  });

  it("marks a level Ask sets on a person's turn, and the press's Undo takes the mark back", () => {
    const s = setup();
    const r = changeRequirementKinds(s.db, {
      rfp_id: s.rfp_id,
      requirement_ids: [s.overview.requirement_id],
      kind: "heading",
      heading_level: 1,
      actor_id: DANA,
      via: "ask",
      level_chosen: true,
    });
    expect(markOf(s)).toBe(DANA);
    expect(
      unmarkKinds(s.db, BY, { rfp_id: s.rfp_id, batch: r.batch! }).ok,
    ).toBe(true);
    expect(markOf(s)).toBeNull();
  });

  it("says the level is kept when a save changes nothing else", () => {
    const s = setup();
    const r = editRequirement(s.db, {
      rfp_id: s.rfp_id,
      requirement_id: s.overview.requirement_id,
      actor_id: DANA,
      via: "button",
      text: s.overview.requirement_text,
      label: s.overview.source_label,
      mandatory_level: s.overview.mandatory_level,
      kind: "heading",
      heading_level: 1,
    });
    expect(r.message).toBe(
      "3.2 saved. Heading 1 is now its level in the Word files.",
    );
  });

  it("prints the workbook's File upload question again when a person puts it in our Word, and leaves it out when they take that back", () => {
    const s = setup();
    const has = () =>
      proposalBody(s.db, s.rfp_id, "latest").some(
        (b) => b.kind === "question" && b.id === s.upload.requirement_id,
      );
    const put = (destination: string | null) =>
      setDestination(s.db, BY, {
        rfp_id: s.rfp_id,
        requirement_id: s.upload.requirement_id,
        destination,
      });
    expect(put("spreadsheet").ok).toBe(false);
    expect(put("word").ok).toBe(true);
    expect(has()).toBe(true);
    expect(put(null).ok).toBe(true);
    expect(has()).toBe(false);
  });
});
