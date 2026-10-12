import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { Db } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { bulkAssignOwner } from "@/lib/library/bulk";
import { areaEntries } from "@/lib/library/owner";
import { CONTENT_DOMAIN_KEYWORDS } from "@/lib/retrieve/domains";
import { addPerson, addSubjectArea, areaNameTaken, areaRows, removeSubjectArea, renameSubjectArea, setAreaPerson, type AreaKey } from "./directory";

/**
 * Settings › People's roster and subject-area acts, defined once (WO-ask, conversion slice D). The
 * page's buttons serve these through `serverAction` in `app/settings/people/actions.ts`; Ask runs
 * the same definitions. Each is a super admin's. Adding someone by name, adding an area, changing
 * who covers one and removing one go on a card; a rename Ask makes itself, and Undo this turn
 * names it back (`./area-undo`). Routing reads the directory everywhere, so each refreshes every page.
 * Saving a person's details, marking someone left and filing a resume stay on the page.
 */
type Said = { ok: boolean; message: string };
type Preview = ActionPreview | ActionRefusal;

const nope = (message: string) => refuse("invalid_input", message);
const everywhere = () => ["/"];
const TOPICS = Object.keys(CONTENT_DOMAIN_KEYWORDS).sort();

const domain = z.string().min(1).describe(`The library topic the area sits under: one of ${TOPICS.join(", ")}.`);
const subject = z.string().nullish().describe("The subject area's name, or null for the topic itself.");
const line_of_business = z.string().nullish().describe("The line of business the area covers, or null for every line.");
const Area = { domain, subject, line_of_business };

const key = (i: { domain: string; subject?: string | null; line_of_business?: string | null }): AreaKey => ({ domain: i.domain, subject: i.subject?.trim() || null, line_of_business: i.line_of_business?.trim() || null });
const areaName = (a: AreaKey) => a.subject ?? a.domain.replace(/_/g, " ");
const personRow = (db: Db, id: string) => db.select().from(people).where(eq(people.person_id, id)).get();
const areaVersion = (db: Db, a: AreaKey) => ({ [`areas:${a.domain}|${a.subject ?? ""}|${a.line_of_business ?? ""}`]: digest(areaRows(db, a).map((r) => [r.domain_owner_id, r.person_id, r.role_type, r.subdomain]).sort()) });
const isButton = (p: Principal) => p.via === "button";

/** The area an act names, or the refusal for one that isn't on People any more. */
function existing(db: Db, i: { domain: string; subject?: string | null; line_of_business?: string | null }): AreaKey | ActionRefusal {
  const a = key(i);
  return areaRows(db, a).length ? a : refusal("area_missing");
}
const isRefusal = (r: unknown): r is ActionRefusal => typeof r === "object" && r !== null && "code" in r;

/** Library entries on the topic a new owner would take over: nobody's, or the old owner's. */
const moving = (db: Db, i: { domain: string; move_entries?: boolean | null; move_from?: string | null; role: string; person_id?: string | null }) =>
  i.role === "primary" && i.person_id && i.move_entries ? areaEntries(db).of(i.domain, i.move_from?.trim() || null) : [];

export const AREA_ACTIONS = {
  /** Someone new, named from a picker (the RFP's owner, lead and writer): just a name; their details are added on People later. */
  person_add: defineAction({
    name: "person_add",
    title: "Add someone to People",
    describe: "Adds someone to People by name alone, so they can own an RFP, a subject area or a question; their details are added on People later.",
    class: "do",
    who: "super_admin",
    undo: "none",
    input: z.object({ name: z.string().describe("Their full name.") }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const name = i.name.trim().replace(/\s+/g, " ");
      if (!name) return nope("Give them a name.");
      if (db.select({ id: people.person_id }).from(people).where(eq(people.name, name)).get()) return nope(`${name} is already on the list.`);
      return { says: `Add ${quoted(name)} to People`, versions: { [`people:${name.toLowerCase()}`]: "new" } };
    },
    lasting: "They go on People for everyone to pick, with no sign-in until someone invites them.",
    run: (i, { db, principal }): Said & { person_id?: string } => {
      const r = addPerson(db, { name: i.name, actor_id: principal.actor_id });
      return r.ok ? { ok: true, message: r.message, person_id: r.person_id } : r;
    },
  }),

  /** A new subject area under a library topic, with its owner and, optionally, a backup. */
  area_create: defineAction({
    name: "area_create",
    title: "Add a subject area",
    describe: "Adds a subject area under a library topic, with its owner and an optional backup, so its questions route to them.",
    class: "do",
    who: "super_admin",
    undo: "none",
    input: z.object({
      ...Area,
      subject: z.string().describe("The new subject area's name."),
      owner_id: z.string().describe("The owner's person id, from People."),
      backup_id: z.string().nullish().describe("The backup's person id, from People, or null for none."),
    }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const a = key(i);
      if (!a.subject) return nope("Name the subject area.");
      if (!(a.domain in CONTENT_DOMAIN_KEYWORDS)) return nope("Pick a library topic.");
      const owner = personRow(db, i.owner_id);
      const backup = i.backup_id ? personRow(db, i.backup_id) : null;
      if (!owner || (i.backup_id && !backup)) return refusal("person_missing");
      if (backup?.person_id === owner.person_id) return nope("The backup has to be someone other than the owner.");
      if (areaNameTaken(db, a.subject, a.line_of_business)) return nope(`${a.subject} is already a subject area.`);
      return {
        says: `Add the subject area ${quoted(a.subject)} under ${a.domain.replace(/_/g, " ")}, owned by ${owner.name}${backup ? ` with ${backup.name} as backup` : ""}`,
        versions: areaVersion(db, a),
      };
    },
    lasting: "Questions on that subject route to its owner from now on, for every RFP.",
    run: (i, { db, principal }): Said => addSubjectArea(db, { ...key(i), owner_id: i.owner_id, backup_id: i.backup_id?.trim() || null, actor_id: principal.actor_id }),
  }),

  /** Change who owns or backs up an area, or clear the backup. A new owner can take over the topic's entries (audit A5-20). */
  area_set_cover: defineAction({
    name: "area_set_cover",
    title: "Change who covers a subject area",
    describe: "Names the owner or backup of a subject area, or clears its backup; a new owner can take over the topic's library entries too.",
    class: "do",
    who: "super_admin",
    undo: "none",
    input: z.object({
      ...Area,
      role: z.enum(["primary", "backup"], { error: "Choose owner or backup." }).describe("primary for the owner, backup for the backup."),
      person_id: z.string().nullish().describe("The person's id, from People, or null to clear the backup."),
      move_entries: z.boolean().nullish().describe("True to give the new owner the topic's library entries too, or null to leave them."),
      move_from: z.string().nullish().describe("The old owner's person id, whose entries move, or null for entries nobody owns."),
    }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const a = existing(db, i);
      if (isRefusal(a)) return a;
      const p = i.person_id ? personRow(db, i.person_id) : null;
      if (i.person_id && !p) return refusal("person_missing");
      if (i.role === "primary" && !p) return nope("A subject area needs an owner. Remove the area instead.");
      const rows = areaRows(db, a);
      const held = rows.filter((r) => r.role_type === i.role);
      if (p && held.length === 1 && held[0].person_id === p.person_id) return nope(`${p.name} already ${i.role === "primary" ? "owns" : "backs up"} ${areaName(a)}.`);
      if (!p && !held.length) return nope(`${areaName(a)} has no backup.`);
      if (p && i.role === "backup" && rows.some((r) => r.role_type === "primary" && r.person_id === p.person_id)) return nope(`${p.name} owns ${areaName(a)}. Pick someone else as backup.`);
      const entries = moving(db, i).length;
      const role = i.role === "primary" ? "owner" : "backup";
      return {
        says: p ? `Make ${p.name} the ${role} for ${areaName(a)}${entries ? ` and give them its ${entries === 1 ? "library entry" : `${entries} library entries`}` : ""}` : `Clear the backup for ${areaName(a)}`,
        versions: { ...areaVersion(db, a), ...(entries ? { content_items: digest(moving(db, i)) } : {}) },
      };
    },
    lasting: "Questions on that area route to the new person from now on, and moved library entries keep their new owner.",
    run: (i, { db, principal }): Said => {
      const a = key(i);
      const person_id = i.person_id?.trim() || null;
      const r = setAreaPerson(db, { ...a, role: i.role, person_id, actor_id: principal.actor_id });
      if (!r.ok) return r;
      const ids = moving(db, { ...i, person_id });
      if (!ids.length) return r;
      const moved = bulkAssignOwner(db, { ids, owner_id: person_id, actor_id: principal.actor_id, reason: `New owner of ${areaName(a)} on People.` });
      return { ok: true, message: moved.ok ? `${r.message} ${moved.message}` : r.message };
    },
  }),

  /** Rename a subject area. Routing and owner suggestions read the name live, so they follow. */
  area_rename: defineAction({
    name: "area_rename",
    title: "Rename a subject area",
    describe: "Renames a subject area; routing and owner suggestions follow the new name.",
    class: "do",
    who: "super_admin",
    undo: "reversed",
    input: z.object({ ...Area, subject: z.string().describe("The area's name now."), to: z.string().describe("Its new name.") }),
    refresh: everywhere,
    preview: (i, { db }): Preview => renameProblem(db, i) ?? { says: `Rename ${quoted(i.subject)} to ${quoted(i.to.trim())}`, versions: areaVersion(db, key(i)) },
    run: (i, { db, principal }): Said | ActionRefusal => {
      // A button keeps its own sentences; whoever else runs it hears the area is gone, or that nothing would change.
      if (!isButton(principal)) {
        const bad = renameProblem(db, i);
        if (bad) return bad;
      }
      return renameSubjectArea(db, { ...key(i), to: i.to, actor_id: principal.actor_id });
    },
  }),

  /** Retire a subject area: its rows go (the event keeps who held them); questions route by topic instead. */
  area_remove: defineAction({
    name: "area_remove",
    title: "Remove a subject area",
    describe: "Removes a subject area from People; its questions route by library topic instead.",
    class: "do",
    who: "super_admin",
    undo: "none",
    input: z.object(Area),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const a = existing(db, i);
      if (isRefusal(a)) return a;
      return { says: `Remove the subject area ${quoted(areaName(a))}`, versions: areaVersion(db, a) };
    },
    lasting: "Its questions route by library topic instead, and its record keeps who covered it.",
    run: (i, { db, principal }): Said => removeSubjectArea(db, { ...key(i), actor_id: principal.actor_id }),
  }),
};

function renameProblem(db: Db, i: { domain: string; subject: string; line_of_business?: string | null; to: string }): ActionRefusal | null {
  const a = existing(db, i);
  if (isRefusal(a)) return a;
  const to = i.to.trim().replace(/\s+/g, " ");
  if (!to) return nope("Name the subject area.");
  if (to === a.subject) return nope(`${to} already has that name. Nothing would change.`);
  if (areaNameTaken(db, to, a.line_of_business, areaRows(db, a))) return nope(`${to} is already a subject area.`);
  return null;
}
