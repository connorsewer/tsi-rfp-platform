import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { LINE_OF_BUSINESS } from "@/lib/domain/enums";
import { department_members, people } from "@/lib/domain/schema";
import { label } from "@/lib/rfp/labels";
import {
  addMember,
  addMemberProblem,
  archiveDepartment,
  archiveProblem,
  createDepartment,
  createProblem,
  departmentRow,
  onlyFor,
  parseLob,
  removeMember,
  removeMemberProblem,
  renameDepartment,
  renameProblem,
} from "./departments";

/**
 * D-408. People's department acts, defined once: the page's buttons serve them through `serverAction` in
 * `app/settings/people/actions.ts`, and Ask runs the same definitions, each on a card a person presses. Members are a
 * writer's to change (Nikki's team are the go-between); adding, renaming and archiving a department are a super admin's.
 */
type Said = { ok: boolean; message: string };
type Preview = ActionPreview | ActionRefusal;

const nope = (message: string) => refuse("invalid_input", message);
const everywhere = () => ["/"];
const department_id = z.string().min(1).describe("The department's id, from People's departments.");
const person_id = z.string().min(1).describe("The person's id, from People.");
const membersVersion = (db: Db, id: string) => ({
  [`department_members:${id}`]: digest(
    db
      .select({ id: department_members.department_member_id, removed: department_members.removed_at })
      .from(department_members)
      .where(eq(department_members.department_id, id))
      .all()
      .map((r) => [r.id, r.removed ?? ""])
      .sort(),
  ),
});
const deptVersion = (db: Db, id: string) => {
  const d = departmentRow(db, id);
  return { [`department:${id}`]: digest([d?.name ?? "", d?.archived_at ?? ""]) };
};
/** The card's choices for the line of business, in the words of the Edit members dialog. */
const LOB_OPTIONS = [{ value: "all", label: "Every line of business" }, ...LINE_OF_BUSINESS.map((l) => ({ value: l, label: label(l) }))];
const nameOf = (db: Db, id: string) => db.select({ name: people.name }).from(people).where(eq(people.person_id, id)).get()?.name ?? "them";

export const DEPARTMENT_ACTIONS = {
  department_create: defineAction({
    name: "department_create",
    title: "Add a department",
    describe: "Adds a department experts can be asked in as a whole, such as Finance or HR.",
    class: "do",
    who: "super_admin",
    undo: "none",
    back: { act: "department_archive" },
    input: z.object({ name: z.string().describe("The department's name, as the person gave it.") }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const bad = createProblem(db, i.name);
      if (bad) return nope(bad);
      const name = i.name.trim().replace(/\s+/g, " ");
      return { says: `Add the department ${quoted(name)}`, versions: { [`departments:${name.toLowerCase()}`]: "new" } };
    },
    lasting: "It shows on People for everyone, with no members until someone adds them.",
    run: (i, { db, principal }): Said & { department_id?: string } => createDepartment(db, { name: i.name, actor_id: principal.actor_id }),
  }),

  department_rename: defineAction({
    name: "department_rename",
    title: "Rename a department",
    describe: "Renames a department on People; its members and its place stay the same.",
    class: "do",
    who: "super_admin",
    undo: "none",
    input: z.object({ department_id, to: z.string().describe("Its new name, as the person gave it.") }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const bad = renameProblem(db, i.department_id, i.to);
      if (bad) return nope(bad);
      return { says: `Rename ${quoted(departmentRow(db, i.department_id)!.name)} to ${quoted(i.to.trim().replace(/\s+/g, " "))}`, versions: deptVersion(db, i.department_id) };
    },
    lasting: "The new name shows everywhere the department is named, and the record keeps the old one.",
    run: (i, { db, principal }): Said => renameDepartment(db, { department_id: i.department_id, to: i.to, actor_id: principal.actor_id }),
  }),

  department_archive: defineAction({
    name: "department_archive",
    title: "Archive a department",
    describe: "Archives a department: it leaves People, and its members are removed from it.",
    class: "do",
    who: "super_admin",
    undo: "none",
    input: z.object({ department_id }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const bad = archiveProblem(db, i.department_id);
      if (bad) return nope(bad);
      return { says: `Archive ${quoted(departmentRow(db, i.department_id)!.name)}`, versions: { ...deptVersion(db, i.department_id), ...membersVersion(db, i.department_id) } };
    },
    lasting: "It leaves People and its members are removed from it, while the record keeps who was in it.",
    run: (i, { db, principal }): Said => archiveDepartment(db, { department_id: i.department_id, actor_id: principal.actor_id }),
  }),

  department_member_add: defineAction({
    name: "department_member_add",
    title: "Add someone to a department",
    describe: "Adds a person from People to a department, for every line of business or one line, which the person chooses on the card.",
    // D-435: the line of business is the person's own field on the card, so Ask never fills it, not even with every line (R-319).
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "department_member_remove" },
    input: z.object({
      department_id,
      person_id,
      lob: z.enum(["all", ...LINE_OF_BUSINESS], { error: "Choose which line of business." }).describe("Every line of business (all), or the one line they answer for. Only the person chooses it, on the card."),
    }),
    person: [{ name: "lob", label: "Line of business, required", kind: "choice", required: true, options: LOB_OPTIONS, noun: "line of business" }],
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const bad = addMemberProblem(db, { ...i, lob: i.lob ?? "all" });
      if (bad) return nope(bad);
      const lob = parseLob(i.lob);
      const who = `${nameOf(db, i.person_id)} to ${departmentRow(db, i.department_id)!.name}`;
      return {
        // The card is drawn before the person picks, so it names the line only once there is one.
        says: i.lob === undefined ? `Add ${who}` : `Add ${who} (${lob ? onlyFor(lob) : "every line of business"})`,
        versions: membersVersion(db, i.department_id),
      };
    },
    lasting: "They are asked with the department from now on.",
    run: (i, { db, principal }): Said => addMember(db, { ...i, actor_id: principal.actor_id }),
  }),

  department_member_remove: defineAction({
    name: "department_member_remove",
    title: "Remove someone from a department",
    describe: "Removes a person from a department, while answers they already gave keep their name.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "department_member_add" },
    input: z.object({ department_id, person_id }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const bad = removeMemberProblem(db, i);
      if (bad) return nope(bad);
      return { says: `Remove ${nameOf(db, i.person_id)} from ${departmentRow(db, i.department_id)!.name}`, versions: membersVersion(db, i.department_id) };
    },
    lasting: "They are no longer asked with the department, while answers they already gave keep their name.",
    run: (i, { db, principal }): Said => removeMember(db, { ...i, actor_id: principal.actor_id }),
  }),
};
