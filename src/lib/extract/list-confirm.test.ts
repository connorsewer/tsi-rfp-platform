import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { document_passages, package_items, requirement_confirmations, requirement_reads, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { confirmList, listStates, rowsRead } from "./list-confirm";
import { changeRequirementKinds, editRequirement } from "./edit";

const NIKKI = "nikki.parker";

function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "FAU", issuer_name: "Florida Atlantic University", lifecycle_state: "package_ready" }).returning().get().rfp_id;
  return { db, rfp_id };
}

function addFile(db: Db, rfp_id: string, name: string) {
  return db
    .insert(package_items)
    .values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: NIKKI, storage_reference: `unused/${name}`, document_type: "solicitation" })
    .returning()
    .get().package_item_id;
}

/** A file's passages, one row each, and its read; `differ` names the rows the two reads disagree on. */
function readFile(db: Db, rfp_id: string, file: string, texts: string[], opts: { complete?: boolean; differ?: number[]; at?: string } = {}) {
  const rows = texts.map((text, i) => {
    const passage_id = `${file}-p${i}`;
    db.insert(document_passages).values({ passage_id, package_item_id: file, rfp_id, ordinal: i, shape: "list_item", text, label: String(i + 1), page: 1, locator: "page 1", anchor: [], style: {}, char_count: text.length }).onConflictDoNothing().run();
    return db
      .insert(requirements)
      .values({ rfp_id, ordinal: i, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "experience", kind: "question", source_reference_ids: [], passage_ids: [passage_id], source_label: String(i + 1), second_read_kind: opts.differ?.includes(i) ? "instruction" : null })
      .returning()
      .get().requirement_id;
  });
  db.insert(requirement_reads)
    .values({ rfp_id, package_item_id: file, correlation_id: "c", passage_count: texts.length, accounted: texts.length, complete: opts.complete ?? true, ...(opts.at ? { read_at: opts.at } : {}) })
    .run();
  return rows;
}

describe("confirming a file's requirements list (D-196)", () => {
  it("counts each file's rows and waits on the kinds the two reads differ on", () => {
    const { db, rfp_id } = setup();
    const a = addFile(db, rfp_id, "A.pdf");
    const b = addFile(db, rfp_id, "B.pdf");
    const rows = readFile(db, rfp_id, a, ["Describe your approach.", "Conflicts of interest."], { differ: [1] });
    readFile(db, rfp_id, b, ["Name your tooling."]);

    const [sa, sb] = listStates(db, rfp_id);
    expect(sa).toMatchObject({ name: "A.pdf", rows: 2, questions: 2, to_confirm: 1, complete: true, confirmed: null });
    expect(sb).toMatchObject({ name: "B.pdf", rows: 1, to_confirm: 0 });
    // The Requirements list passes the rows it read; the states are the same.
    expect(listStates(db, rfp_id, rowsRead(db, rfp_id))).toEqual([sa, sb]);

    const refused = confirmList(db, { rfp_id, package_item_id: a, actor_id: NIKKI });
    expect(refused).toMatchObject({ ok: false, code: "invalid_input" });
    expect(refused.message).toContain("the type of 1 row still needs confirming");

    // Picking the kind settles it, and then the list can be confirmed.
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [rows[1]], kind: "instruction", heading_level: null, actor_id: NIKKI }).ok).toBe(true);
    expect(confirmList(db, { rfp_id, package_item_id: a, actor_id: NIKKI })).toMatchObject({ ok: true });
    const after = listStates(db, rfp_id)[0];
    expect(after.confirmed?.by).toBe(NIKKI);
    expect(after).toMatchObject({ rows: 2, questions: 1, to_confirm: 0 });
    expect(db.select().from(requirement_confirmations).all()).toMatchObject([{ package_item_id: a, rows: 2, questions: 1, confirmed_by: NIKKI }]);
    const [event] = db.select().from(workflow_events).all().filter((e) => e.event_type === "requirements.confirmed");
    expect(event).toMatchObject({ actor_id: NIKKI, related_object_id: a });

    // Confirming again changes nothing.
    expect(confirmList(db, { rfp_id, package_item_id: a, actor_id: NIKKI })).toMatchObject({ ok: false });
    expect(db.select().from(requirement_confirmations).all()).toHaveLength(1);
  });

  it("refuses a file that is not read whole, or has no read", () => {
    const { db, rfp_id } = setup();
    const a = addFile(db, rfp_id, "A.pdf");
    expect(confirmList(db, { rfp_id, package_item_id: a, actor_id: NIKKI }).message).toContain("has not been read for requirements");
    readFile(db, rfp_id, a, ["Describe your approach."], { complete: false });
    expect(confirmList(db, { rfp_id, package_item_id: a, actor_id: NIKKI }).message).toContain("some of the file is still unread");

    // Rows the second read never reached keep the read from being whole, so they can't be confirmed away.
    const b = addFile(db, rfp_id, "B.pdf");
    db.insert(requirement_reads).values({ rfp_id, package_item_id: b, correlation_id: "c", passage_count: 2, accounted: 2, by_kind: { question: 2, read_once: 2 }, complete: false }).run();
    expect(confirmList(db, { rfp_id, package_item_id: b, actor_id: NIKKI }).message).toContain("the second read never checked 2 rows of it");
  });

  it("stands through a person's corrections, and a new read of the file asks for a fresh confirm", () => {
    const { db, rfp_id } = setup();
    const a = addFile(db, rfp_id, "A.pdf");
    const [row] = readFile(db, rfp_id, a, ["Describe your approach."], { at: "2026-10-13T10:00:00.000Z" });
    expect(confirmList(db, { rfp_id, package_item_id: a, actor_id: NIKKI }).ok).toBe(true);

    editRequirement(db, { rfp_id, requirement_id: row, text: "Describe your approach to the work.", label: "1", mandatory_level: "mandatory", kind: "question", heading_level: null, actor_id: NIKKI });
    expect(listStates(db, rfp_id)[0].confirmed?.by).toBe(NIKKI);

    db.insert(requirement_reads).values({ rfp_id, package_item_id: a, correlation_id: "c2", passage_count: 1, accounted: 1, complete: true, read_at: "2026-10-14T10:00:00.000Z" }).run();
    const s = listStates(db, rfp_id)[0];
    expect(s.confirmed).toBeNull();
    expect(s.earlier?.by).toBe(NIKKI);
    expect(confirmList(db, { rfp_id, package_item_id: a, actor_id: "joana.ramos" }).ok).toBe(true);
    expect(listStates(db, rfp_id)[0].confirmed?.by).toBe("joana.ramos");
  });
});
