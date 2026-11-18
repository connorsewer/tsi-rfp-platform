import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { document_passages, package_items, people, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { eq, sql } from "drizzle-orm";
import { recordEvent } from "@/lib/domain/events";
import { addRequirement, changeRequirementKinds, editRequirement, joinRows, splitRow } from "./edit";
import { requirementsView } from "./requirements-view";
import type { Principal } from "@/lib/actions/principal";
import { readView } from "@/lib/ask/views";
import { requirementsPageView } from "@/lib/ask/views/requirements";

function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Oakland CC", issuer_name: "Oakland Community College", lifecycle_state: "planning" }).returning().get().rfp_id;
  db.insert(people).values({ person_id: "neil.r", name: "Neil Reforsado" }).onConflictDoUpdate({ target: people.person_id, set: { name: sql`excluded.name` } }).run();
  const file = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "Sample Agreement.docx", normalized_display_name: "Sample Agreement", captured_by: "neil.r", storage_reference: "unused/a.docx", document_type: "terms" }).returning().get().package_item_id;
  let n = 0;
  // A row read from the file: its words are the file's own.
  const add = (text: string) => {
    const passage_id = `p${n}`;
    db.insert(document_passages).values({ passage_id, package_item_id: file, rfp_id, ordinal: n, shape: "paragraph", text, label: null, page: 1, locator: "page 1", anchor: [], style: {}, char_count: text.length }).run();
    return db.insert(requirements).values({ rfp_id, ordinal: n++, requirement_text: text, normalized_requirement: text, category: "general", kind: "instruction", mandatory_level: "mandatory", source_reference_ids: [], passage_ids: [passage_id] }).returning().get().requirement_id;
  };
  const edit = (id: string, text: string, kind = "instruction") => editRequirement(db, { rfp_id, requirement_id: id, actor_id: "neil.r", text, mandatory_level: "mandatory", kind });
  const words = (id: string) => requirementsView(db, rfp_id).rows.find((r) => r.id === id)?.words ?? null;
  return { db, rfp_id, add, edit, words };
}

describe("D-393: Words changed", () => {
  it("names who changed a row's words, when, how often, and the file's words before", () => {
    const { add, edit, words } = setup();
    const id = add("Maintain liability of not less than $XXXX each occurrence.");
    expect(words(id)).toBeNull();
    expect(edit(id, "Maintain liability of not less than $1,000,000 each occurrence.").ok).toBe(true);
    expect(edit(id, "Maintain liability of not less than $1,000,000 each occurrence, $2,000,000 in total.").ok).toBe(true);
    expect(words(id)).toMatchObject({ by: "Neil Reforsado", with_ask: false, times: 2, before: "Maintain liability of not less than $XXXX each occurrence." });
  });

  it("does not count a change of type or level, a split, or words put back as the file had them", () => {
    const { db, rfp_id, add, edit, words } = setup();
    const typed = add("Describe your collection approach.");
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [typed], kind: "question", actor_id: "neil.r" }).ok).toBe(true);
    expect(edit(typed, "Describe your collection approach.", "boilerplate").ok).toBe(true);
    expect(words(typed)).toBeNull();

    const cut = add("Sign the agreement. Return it with the proposal.");
    expect(splitRow(db, { rfp_id, requirement_id: cut, second_starts: "Return it", first_kind: "instruction", second_kind: "instruction", actor_id: "neil.r" }).ok).toBe(true);
    expect(words(cut)).toBeNull();

    const back = add("Provide three references.");
    edit(back, "Provide five references.");
    edit(back, "Provide three references.");
    expect(words(back)).toBeNull();
  });

  it("leaves out a row typed by hand, and keeps the mark without a Before when a changed row is then split or joined", () => {
    const { db, rfp_id, add, edit, words } = setup();
    const typed = addRequirement(db, { rfp_id, actor_id: "neil.r", text: "Our own question.", mandatory_level: "mandatory", kind: "instruction" }).requirement_id!;
    edit(typed, "Our own question, said better.");
    expect(words(typed)).toBeNull();

    const cut = add("Sign the agreement. Return it with the proposal.");
    edit(cut, "Sign the agreement in blue ink. Return it with the proposal.");
    expect(splitRow(db, { rfp_id, requirement_id: cut, second_starts: "Return it", first_kind: "instruction", second_kind: "instruction", actor_id: "neil.r" }).ok).toBe(true);
    expect(words(cut)).toMatchObject({ times: 1, before: null, parts: [] });

    const a = add("Provide proof of insurance.");
    const b = add("Name TSI as additional insured.");
    edit(a, "Provide a certificate of insurance.");
    expect(joinRows(db, { rfp_id, requirement_ids: [a, b], actor_id: "neil.r" }).ok).toBe(true);
    const joined = [a, b].map(words).find(Boolean);
    expect(joined).toMatchObject({ before: null, parts: [] });
  });

  it("reads an edit Undo took back as never made, and says when Ask made the change", () => {
    const { db, rfp_id, add, edit, words } = setup();
    const id = add("Provide proof of insurance.");
    edit(id, "Provide a certificate of insurance.");
    const e = db.select().from(workflow_events).all().filter((x) => x.event_type === "requirement.edited").at(-1)!;
    recordEvent(db, { rfp_id, event_type: "requirement.edited", actor_type: "user", actor_id: "neil.r", correlation_id: "u", related_object_type: "requirement", related_object_id: id, metadata: { changed: ["requirement_text"], before: { requirement_text: "Provide a certificate of insurance." }, after: { requirement_text: "Provide proof of insurance." }, reverses: e.event_id, reverses_type: "requirement.edited" } });
    expect(words(id)).toBeNull();

    db.update(requirements).set({ requirement_text: "Provide a current certificate of insurance." }).where(eq(requirements.requirement_id, id)).run();
    recordEvent(db, { rfp_id, event_type: "requirement.edited", actor_type: "user", actor_id: "neil.r", correlation_id: "a", related_object_type: "requirement", related_object_id: id, via: "ask", metadata: { changed: ["requirement_text"], before: { requirement_text: "Provide proof of insurance." }, after: { requirement_text: "Provide a current certificate of insurance." } } });
    expect(words(id)).toMatchObject({ with_ask: true, times: 1, before: "Provide proof of insurance." });
  });

  it("is in Ask's Requirements view as the page shows it: the Words filter, the row's mark and the opened row's history", async () => {
    const { db, rfp_id, add, edit } = setup();
    db.insert(people).values({ person_id: "p-w1", name: "Wendy One" }).run();
    const W1: Principal = { person_id: "p-w1", actor_id: "wendy.one", role: "writer", via: "ask", correlation_id: "ask.wendy.one.t" };
    const changed = add("Maintain liability of $XXXX.");
    const kept = add("Provide three references.");
    edit(changed, "Maintain liability of $1,000,000.");
    type Read = { ok: true; data: { rows: Array<{ id: string; words_changed?: boolean }>; open: { words_changed?: { by: string; times: number; before: unknown } } | null } };
    const only = (await readView(db, W1, `/rfps/${rfp_id}/requirements?words=changed&req=${changed}`, [requirementsPageView])) as Read;
    expect(only.data.rows.map((r) => r.id)).toEqual([changed]);
    expect(only.data.rows[0].words_changed).toBe(true);
    expect(only.data.open?.words_changed).toMatchObject({ by: "Neil Reforsado", times: 1 });
    expect(JSON.stringify(only.data.open?.words_changed?.before)).toContain("Maintain liability of $XXXX.");
    const rest = (await readView(db, W1, `/rfps/${rfp_id}/requirements?words=not_changed`, [requirementsPageView])) as Read;
    expect(rest.data.rows.map((r) => r.id)).toEqual([kept]);
    expect(rest.data.rows[0].words_changed).toBeUndefined();
  });
});
