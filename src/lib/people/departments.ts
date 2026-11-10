import { and, asc, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import {
  LINE_OF_BUSINESS,
  type LineOfBusiness,
  type WorkflowEventType,
} from "@/lib/domain/enums";
import { recordEvent } from "@/lib/domain/events";
import { department_asks, department_members, departments, people, requirement_gates } from "@/lib/domain/schema";
import { label } from "@/lib/rfp/labels";
import {
  EXPERT_GROUPS,
  GROUP_WORDS,
  type GroupWords,
} from "@/lib/extract/expert-groups";

/**
 * D-408. Departments experts are asked in as a whole. A person can be in several; a membership can be limited to one
 * line of business ("Only TSI Canada"). Removing a member ends their row and keeps it; nothing is deleted. Writers and
 * super admins change members (Nikki's team are the go-between); only super admins add, rename or archive a department.
 */

export type DepartmentResult =
  | { ok: true; message: string; department_id?: string }
  | { ok: false; message: string };

export interface DepartmentMember {
  member_id: string;
  person_id: string;
  name: string;
  title: string | null;
  only_for_lob: LineOfBusiness | null;
  added_by: string;
  added_at: string;
}

export interface DepartmentView {
  department_id: string;
  key: string | null;
  name: string;
  members: DepartmentMember[];
}

/** "Only TSI Canada": the one wording for a membership limited to a line of business. */
export const onlyFor = (lob: LineOfBusiness) => `Only ${label(lob)}`;

const cleanName = (s: string) => s.trim().replace(/\s+/g, " ");

function logEvent(
  db: Db | Tx,
  e: {
    event_type: WorkflowEventType;
    actor_id: string;
    previous_state: string | null;
    new_state: string | null;
    related_object_id: string;
    metadata: Record<string, unknown>;
  },
) {
  recordEvent(db, {
    correlation_id: `department-${crypto.randomUUID()}`,
    rfp_id: null,
    actor_type: "user",
    related_object_type: "department",
    ...e,
  });
}

/** Departments still in use, in their order. */
export function activeDepartments(db: Db) {
  return db
    .select()
    .from(departments)
    .where(isNull(departments.archived_at))
    .orderBy(asc(departments.sort), asc(departments.name))
    .all();
}

export function departmentRow(db: Db, department_id: string) {
  return db
    .select()
    .from(departments)
    .where(eq(departments.department_id, department_id))
    .get();
}

/** Current members of every active department, in department order, names sorted. */
export function departmentsView(db: Db): DepartmentView[] {
  const rows = db
    .select({
      member_id: department_members.department_member_id,
      department_id: department_members.department_id,
      person_id: people.person_id,
      name: people.name,
      title: people.title,
      only_for_lob: department_members.only_for_lob,
      added_by: department_members.added_by,
      added_at: department_members.added_at,
    })
    .from(department_members)
    .innerJoin(people, eq(people.person_id, department_members.person_id))
    .where(isNull(department_members.removed_at))
    .all();
  const byDept = Map.groupBy(rows, (r) => r.department_id);
  return activeDepartments(db).map((d) => ({
    department_id: d.department_id,
    key: d.key,
    name: d.name,
    members: (byDept.get(d.department_id) ?? [])
      .map(({ department_id: _d, ...m }) => m)
      .sort((a, b) => a.name.localeCompare(b.name)),
  }));
}

/** Each person's departments, as Everyone's Department column reads them: "Finance, HR (Only TSI Canada)". */
export function departmentsByPerson(
  view: DepartmentView[],
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const d of view)
    for (const m of d.members)
      out.set(m.person_id, [
        ...(out.get(m.person_id) ?? []),
        m.only_for_lob ? `${d.name} (${onlyFor(m.only_for_lob)})` : d.name,
      ]);
  return out;
}

const nameTaken = (db: Db, name: string, except?: string) =>
  activeDepartments(db).some(
    (d) =>
      d.department_id !== except && d.name.toLowerCase() === name.toLowerCase(),
  );

/** Why a new department cannot be added under that name, or null. */
export function createProblem(db: Db, name: string): string | null {
  const n = cleanName(name);
  if (!n) return "Name the department.";
  if (n.length > 60) return "Keep the name under 60 characters.";
  if (nameTaken(db, n)) return `${n} is already a department.`;
  return null;
}

export function createDepartment(
  db: Db,
  input: { name: string; actor_id: string },
): DepartmentResult {
  if (!input.actor_id.trim())
    return { ok: false, message: "A person has to make this change." };
  const bad = createProblem(db, input.name);
  if (bad) return { ok: false, message: bad };
  const name = cleanName(input.name);
  const sort = Math.max(0, ...activeDepartments(db).map((d) => d.sort)) + 1;
  const row = db.transaction((tx) => {
    const made = tx
      .insert(departments)
      .values({ name, sort })
      .returning()
      .get();
    logEvent(tx, {
      event_type: "department.created",
      actor_id: input.actor_id,
      previous_state: null,
      new_state: name,
      related_object_id: made.department_id,
      metadata: { name },
    });
    return made;
  });
  return {
    ok: true,
    message: `${name} is added.`,
    department_id: row.department_id,
  };
}

export function renameProblem(
  db: Db,
  department_id: string,
  to: string,
): string | null {
  const d = departmentRow(db, department_id);
  if (!d || d.archived_at) return "That department is not on People any more.";
  const n = cleanName(to);
  if (!n) return "Name the department.";
  if (n.length > 60) return "Keep the name under 60 characters.";
  if (n === d.name) return `${n} already has that name. Nothing would change.`;
  if (nameTaken(db, n, department_id)) return `${n} is already a department.`;
  return null;
}

export function renameDepartment(
  db: Db,
  input: { department_id: string; to: string; actor_id: string },
): DepartmentResult {
  if (!input.actor_id.trim())
    return { ok: false, message: "A person has to make this change." };
  const bad = renameProblem(db, input.department_id, input.to);
  if (bad) return { ok: false, message: bad };
  const d = departmentRow(db, input.department_id)!;
  const to = cleanName(input.to);
  db.transaction((tx) => {
    tx.update(departments)
      .set({ name: to })
      .where(eq(departments.department_id, d.department_id))
      .run();
    logEvent(tx, {
      event_type: "department.renamed",
      actor_id: input.actor_id,
      previous_state: d.name,
      new_state: to,
      related_object_id: d.department_id,
      metadata: { from: d.name, to },
    });
  });
  return { ok: true, message: `${d.name} is now ${to}.` };
}

export function archiveProblem(db: Db, department_id: string): string | null {
  const d = departmentRow(db, department_id);
  if (!d || d.archived_at) return "That department is not on People any more.";
  // A department gates are suggested for keeps its place, so Download gates never names one People hides; rename it instead.
  if (d.key)
    return `Gates about ${d.name} go to it, so it stays. Rename it instead.`;
  if (activeDepartments(db).length <= 1) return "Keep at least one department.";
  // D-409: open items stay with a department until someone moves them or takes them back.
  const open = db
    .select({ d: requirement_gates.final_disposition, by: requirement_gates.decided_by })
    .from(department_asks)
    .innerJoin(requirement_gates, eq(requirement_gates.requirement_id, department_asks.requirement_id))
    .where(and(eq(department_asks.department_id, d.department_id), eq(department_asks.state, "open")))
    .all()
    .filter((g) => g.d === "unresolved" && !g.by).length;
  if (open) return `Move or take back its ${open === 1 ? "open item" : `${open} open items`} first.`;
  return null;
}

/** Archive: it leaves People and the pickers; its members' rows end with it, and the record keeps who they were. */
export function archiveDepartment(
  db: Db,
  input: { department_id: string; actor_id: string },
  now: Date = new Date(),
): DepartmentResult {
  if (!input.actor_id.trim())
    return { ok: false, message: "A person has to make this change." };
  const bad = archiveProblem(db, input.department_id);
  if (bad) return { ok: false, message: bad };
  const d = departmentRow(db, input.department_id)!;
  const at = now.toISOString();
  const members = db
    .select()
    .from(department_members)
    .where(
      and(
        eq(department_members.department_id, d.department_id),
        isNull(department_members.removed_at),
      ),
    )
    .all();
  db.transaction((tx) => {
    tx.update(departments)
      .set({ archived_at: at })
      .where(eq(departments.department_id, d.department_id))
      .run();
    tx.update(department_members)
      .set({ removed_at: at, removed_by: input.actor_id })
      .where(
        and(
          eq(department_members.department_id, d.department_id),
          isNull(department_members.removed_at),
        ),
      )
      .run();
    logEvent(tx, {
      event_type: "department.archived",
      actor_id: input.actor_id,
      previous_state: d.name,
      new_state: null,
      related_object_id: d.department_id,
      metadata: {
        name: d.name,
        ended: members.map((m) => ({
          person_id: m.person_id,
          only_for_lob: m.only_for_lob,
        })),
      },
    });
  });
  return { ok: true, message: `${d.name} is archived.` };
}

const currentMember = (db: Db, department_id: string, person_id: string) =>
  db
    .select()
    .from(department_members)
    .where(
      and(
        eq(department_members.department_id, department_id),
        eq(department_members.person_id, person_id),
        isNull(department_members.removed_at),
      ),
    )
    .get();

/** `lob` is "all" for every line of business, or one line; anything else is a missing choice. */
export function parseLob(
  lob: string | null | undefined,
): LineOfBusiness | null | undefined {
  const v = (lob ?? "").trim();
  if (v === "all") return null;
  return (LINE_OF_BUSINESS as readonly string[]).includes(v)
    ? (v as LineOfBusiness)
    : undefined;
}

export function addMemberProblem(
  db: Db,
  input: {
    department_id: string;
    person_id: string;
    lob: string | null | undefined;
  },
): string | null {
  const d = departmentRow(db, input.department_id);
  if (!d || d.archived_at) return "That department is not on People any more.";
  const p = db
    .select()
    .from(people)
    .where(eq(people.person_id, input.person_id))
    .get();
  if (!p) return "That person is not on People.";
  if (parseLob(input.lob) === undefined)
    return "Choose which line of business.";
  if (currentMember(db, d.department_id, p.person_id))
    return `${p.name} is already in ${d.name}.`;
  return null;
}

export function addMember(
  db: Db,
  input: {
    department_id: string;
    person_id: string;
    lob: string | null | undefined;
    actor_id: string;
  },
): DepartmentResult {
  if (!input.actor_id.trim())
    return { ok: false, message: "A person has to make this change." };
  const bad = addMemberProblem(db, input);
  if (bad) return { ok: false, message: bad };
  const d = departmentRow(db, input.department_id)!;
  const p = db
    .select()
    .from(people)
    .where(eq(people.person_id, input.person_id))
    .get()!;
  const only_for_lob = parseLob(input.lob) ?? null;
  db.transaction((tx) => {
    const row = tx
      .insert(department_members)
      .values({
        department_id: d.department_id,
        person_id: p.person_id,
        only_for_lob,
        added_by: input.actor_id,
      })
      .returning()
      .get();
    logEvent(tx, {
      event_type: "department.member_added",
      actor_id: input.actor_id,
      previous_state: null,
      new_state: p.name,
      related_object_id: d.department_id,
      metadata: {
        department: d.name,
        person_id: p.person_id,
        name: p.name,
        only_for_lob,
        member_id: row.department_member_id,
      },
    });
  });
  return {
    ok: true,
    message: `${p.name} is in ${d.name} (${only_for_lob ? onlyFor(only_for_lob) : "every line of business"}).`,
  };
}

export function removeMemberProblem(
  db: Db,
  input: { department_id: string; person_id: string },
): string | null {
  const d = departmentRow(db, input.department_id);
  if (!d || d.archived_at) return "That department is not on People any more.";
  if (!currentMember(db, d.department_id, input.person_id))
    return "They are not in that department.";
  return null;
}

export function removeMember(
  db: Db,
  input: { department_id: string; person_id: string; actor_id: string },
  now: Date = new Date(),
): DepartmentResult {
  if (!input.actor_id.trim())
    return { ok: false, message: "A person has to make this change." };
  const bad = removeMemberProblem(db, input);
  if (bad) return { ok: false, message: bad };
  const d = departmentRow(db, input.department_id)!;
  const m = currentMember(db, d.department_id, input.person_id)!;
  const name =
    db
      .select({ name: people.name })
      .from(people)
      .where(eq(people.person_id, input.person_id))
      .get()?.name ?? "They";
  db.transaction((tx) => {
    tx.update(department_members)
      .set({ removed_at: now.toISOString(), removed_by: input.actor_id })
      .where(
        eq(department_members.department_member_id, m.department_member_id),
      )
      .run();
    logEvent(tx, {
      event_type: "department.member_removed",
      actor_id: input.actor_id,
      previous_state: name,
      new_state: null,
      related_object_id: d.department_id,
      metadata: {
        department: d.name,
        person_id: input.person_id,
        name,
        only_for_lob: m.only_for_lob,
        member_id: m.department_member_id,
      },
    });
  });
  return { ok: true, message: `${name} is no longer in ${d.name}.` };
}

/** How many departments a person is in now (erasing them waits until they are removed). */
export function membershipsOf(db: Db, person_id: string): number {
  return db
    .select()
    .from(department_members)
    .where(
      and(
        eq(department_members.person_id, person_id),
        isNull(department_members.removed_at),
      ),
    )
    .all().length;
}

/**
 * The name each gate group shows: the department with that key, as People names it now. The category-to-group
 * suggestion stays fixed in code in this release (`expertGroup`); a renamed department keeps its key, so it keeps its gates.
 */
export function departmentWords(db: Db): GroupWords {
  const out = { ...GROUP_WORDS };
  for (const d of db
    .select({ key: departments.key, name: departments.name })
    .from(departments)
    .all())
    if (d.key && (EXPERT_GROUPS as readonly string[]).includes(d.key))
      out[d.key as keyof GroupWords] = d.name;
  return out;
}
