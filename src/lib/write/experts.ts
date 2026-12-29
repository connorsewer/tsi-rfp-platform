import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { departments, people, requirements } from "@/lib/domain/schema";
import { contactOf, type Contact } from "@/lib/people/directory";
import { label as areaLabel } from "@/lib/rfp/labels";
import { coverLookup } from "./owners";

/**
 * D-509. Who a question or gate goes to: the expert a person chose, a person or a department, or "no expert"
 * (the RFP's writer drafts it); until someone chooses, Signet's suggestion from the subject area (D-022),
 * marked as one. Every place that names a row's expert reads this, so the Triage column, the filter, the
 * ask dialogs and Ask say the same thing.
 */
export type QuestionExpert =
  | { kind: "person"; id: string; name: string; area: string | null; suggested: boolean }
  | { kind: "department"; id: string; name: string; area: null; suggested: false }
  | { kind: "none"; suggested: false };

type Row = Pick<typeof requirements.$inferSelect, "category" | "requirement_text" | "expert_person_id" | "expert_department_id" | "expert_set_by">;

/** One RFP's lookup: names and the subject-area covers are read once. Null where nobody chose and nobody covers the subject. */
export function questionExperts(db: Db, rfp_id: string, now: Date = new Date()): (row: Row) => QuestionExpert | null {
  const cover = coverLookup(db, rfp_id, now);
  const personNames = new Map<string, string>();
  const departmentNames = new Map<string, string | null>();
  const personName = (id: string) => {
    if (!personNames.has(id)) personNames.set(id, db.select({ name: people.name }).from(people).where(eq(people.person_id, id)).get()?.name ?? "Someone who left");
    return personNames.get(id)!;
  };
  // An archived department is no longer a place to send work.
  const departmentName = (id: string) => {
    if (!departmentNames.has(id)) {
      const d = db.select({ name: departments.name, archived_at: departments.archived_at }).from(departments).where(eq(departments.department_id, id)).get();
      departmentNames.set(id, d && !d.archived_at ? d.name : null);
    }
    return departmentNames.get(id)!;
  };
  return (row) => {
    if (row.expert_set_by) {
      if (row.expert_person_id) return { kind: "person", id: row.expert_person_id, name: personName(row.expert_person_id), area: null, suggested: false };
      if (!row.expert_department_id) return { kind: "none", suggested: false };
      const name = departmentName(row.expert_department_id);
      if (name) return { kind: "department", id: row.expert_department_id, name, area: null, suggested: false };
      // An archived department reads as unset, never as "No expert" (a person's choice): the suggestion shows again.
    }
    const c = cover(row);
    return c?.ask ? { kind: "person", id: c.ask.person_id, name: c.ask.name, area: c.subject ?? areaLabel(c.domain), suggested: true } : null;
  };
}

/**
 * D-537. The expert a person chose for a row, the one every ask uses: a person (with how to reach them, or no
 * contact when they are no longer on People), a department, or "No expert". Null while nobody chose and
 * Signet's subject-area suggestion stands. Answers' Expert line and `recipientFor` both read this.
 */
export type ChosenExpert =
  | { kind: "person"; id: string; name: string; contact: Contact | null }
  | { kind: "department"; id: string; name: string }
  | { kind: "none" };

/** One RFP's lookup of chosen experts; each person is read once. */
export function chosenExperts(db: Db, rfp_id: string): (row: Row) => ChosenExpert | null {
  const expertOf = questionExperts(db, rfp_id);
  const contacts = new Map<string, Contact | null>();
  return (row) => {
    // Unchosen rows stop here, before the suggestion is worked out.
    if (!row.expert_set_by) return null;
    const e = expertOf(row);
    if (!e || e.suggested) return null;
    if (e.kind === "person") {
      if (!contacts.has(e.id)) contacts.set(e.id, contactOf(db, e.id));
      return { kind: "person", id: e.id, name: e.name, contact: contacts.get(e.id)! };
    }
    return e.kind === "department" ? { kind: "department", id: e.id, name: e.name } : { kind: "none" };
  };
}

/** The words a row shows for its expert: "Neil Carter", "Legal department", "No expert". */
export function expertWords(e: QuestionExpert | null): string {
  if (!e || e.kind === "none") return "No expert";
  return e.kind === "department" ? `${e.name} department` : e.name;
}

/** The stored choice of some rows, as the act's preview and its reverser read it. */
export function storedExperts(db: Db, requirement_ids: string[]) {
  if (!requirement_ids.length) return [];
  return db
    .select({
      requirement_id: requirements.requirement_id,
      expert_person_id: requirements.expert_person_id,
      expert_department_id: requirements.expert_department_id,
      expert_set_by: requirements.expert_set_by,
      expert_set_at: requirements.expert_set_at,
    })
    .from(requirements)
    .where(inArray(requirements.requirement_id, requirement_ids))
    .all();
}
