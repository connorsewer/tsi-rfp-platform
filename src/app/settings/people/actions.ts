"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { addPerson, markLeft, markRejoined, updatePerson, type AreaKey } from "@/lib/people/directory";
import { serverAction } from "@/lib/actions/server";
import { addLibraryDocument } from "@/lib/library/document-upload";
import { turnOff } from "@/lib/auth/accounts";
import { operator, superAdmin, writer } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { copyPageLink, type CopyRefused } from "@/lib/review/expert-page";
import { emailTouchesList, operatorEmails, personEmail, personOnList } from "@/lib/shell/operator";

/**
 * Settings › People: the roster and the subject-area map, edited in place. Routing reads the
 * directory everywhere (questions, SME asks, library owners, Today's gaps), so every page refreshes.
 */

export interface PeopleActionResult {
  ok: boolean;
  message: string;
  /** Refused for want of the admin password (src/lib/shell/admin-gate.ts). */
  admin?: true;
}

const field = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const refresh = <T extends { ok: boolean; message: string }>(r: T) => {
  if (r.ok) revalidatePath("/", "layout");
  return { ok: r.ok, message: r.message };
};
const person = (fd: FormData) => ({
  name: field(fd, "name"),
  title: field(fd, "title"),
  department: field(fd, "department"),
  email: field(fd, "email"),
  phone: field(fd, "phone"),
  rfp_responsibility: field(fd, "rfp_responsibility"),
  ...(fd.has("drafting_speed") ? { drafting_speed: field(fd, "drafting_speed") } : {}),
});
const area = (fd: FormData): AreaKey => ({ domain: field(fd, "domain"), subject: field(fd, "subject") || null, line_of_business: field(fd, "line_of_business") || null });

export async function savePerson(fd: FormData): Promise<PeopleActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const id = field(fd, "person_id");
  const db = getDb();
  const p = person(fd);
  // Giving someone an operator's address, or taking it away, would make or unmake an operator.
  if (emailTouchesList(id ? personEmail(db, id) : null, p.email, operatorEmails())) {
    const op = await operator();
    if (!op.ok) return op;
  }
  return refresh(id ? updatePerson(db, { ...p, person_id: id, actor_id: gate.me.actorId }) : addPerson(db, { ...p, actor_id: gate.me.actorId }));
}

/**
 * Someone new, named from a picker (the RFP's owner, lead and writer): they go on the roster with
 * just a name, and their title and email can be added on People later. Hands back their id so
 * the picker can assign them in the same save. Defined once in `lib/people/area-actions.ts`.
 */
export const addPersonFromPicker = serverAction("person_add", (fd: FormData) => ({ name: field(fd, "name") }));

export async function setPersonLeft(fd: FormData): Promise<PeopleActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const input = { person_id: field(fd, "person_id"), actor_id: gate.me.actorId };
  if (personOnList(getDb(), input, operatorEmails())) {
    const op = await operator();
    if (!op.ok) return op;
  }
  if (field(fd, "left") === "0") return refresh(markRejoined(getDb(), input));
  const r = markLeft(getDb(), input);
  // D-089: someone who has left can't sign in any more.
  if (r.ok) turnOff(getDb(), input);
  return refresh(r);
}

/** The subject-area acts, each defined once in `lib/people/area-actions.ts`. */
export const setAreaCover = serverAction("area_set_cover", (fd: FormData) => ({ ...area(fd), role: field(fd, "role"), person_id: field(fd, "person_id") || null, move_entries: field(fd, "move_entries") === "1", move_from: field(fd, "move_from") || null }));

export const createSubjectArea = serverAction("area_create", (fd: FormData) => ({ ...area(fd), subject: field(fd, "subject"), owner_id: field(fd, "owner_id"), backup_id: field(fd, "backup_id") || null }));

export const renameArea = serverAction("area_rename", (fd: FormData) => ({ ...area(fd), subject: field(fd, "subject"), to: field(fd, "to") }));

export const removeArea = serverAction("area_remove", (fd: FormData) => area(fd));

/** D-408. Departments experts are asked in, each defined once in `lib/people/department-actions.ts`. */
export const createDepartmentAction = serverAction("department_create", (fd: FormData) => ({ name: field(fd, "name") }));
export const renameDepartmentAction = serverAction("department_rename", (fd: FormData) => ({ department_id: field(fd, "department_id"), to: field(fd, "to") }));
export const archiveDepartmentAction = serverAction("department_archive", (fd: FormData) => ({ department_id: field(fd, "department_id") }));
export const addDepartmentMember = serverAction("department_member_add", (fd: FormData) => ({ department_id: field(fd, "department_id"), person_id: field(fd, "person_id"), lob: field(fd, "lob") }));
export const removeDepartmentMember = serverAction("department_member_remove", (fd: FormData) => ({ department_id: field(fd, "department_id"), person_id: field(fd, "person_id") }));

/** D-273: a person's one expert link across RFPs, made again when they lost it, or stopped at once. */
export const newExpertPageAction = serverAction("expert_page_new", (fd: FormData) => ({ person_id: field(fd, "person_id") }));
export const stopExpertPageAction = serverAction("expert_page_stop", (fd: FormData) => ({ person_id: field(fd, "person_id") }));

export type CopyLinkResult =
  | { ok: true; path: string; expires_at: string; made_by: string; made_at: string; last_copy: { by: string; at: string } | null }
  | { ok: false; reason: CopyRefused | "refused"; message: string };

/**
 * D-341. Shows a writer or super admin an expert's link again, and records the copy (who and when, never
 * the link). No Ask way by design: a link is a key, and an Ask conversation is saved and can be shared.
 */
export async function copyExpertLinkAction(fd: FormData): Promise<CopyLinkResult> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, reason: "refused", message: gate.message };
  const r = copyPageLink(getDb(), { person_id: field(fd, "person_id"), actor_id: gate.me.actorId });
  if (!r.ok) return { ...r, message: "Signet cannot show this link." };
  return { ...r, made_by: actorName(r.made_by), last_copy: r.last_copy && { by: actorName(r.last_copy.by), at: r.last_copy.at } };
}

/** D-097. A resume or bio for one person, filed on the People shelf where key personnel packs look. */
export async function addPersonFile(fd: FormData): Promise<PeopleActionResult & { id?: string }> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose a file." };
  const doc_type = field(fd, "doc_type") === "bio" ? "bio" : "resume";
  const r = await addLibraryDocument(getDb(), {
    file_name: file.name,
    buffer: Buffer.from(await file.arrayBuffer()),
    actor_id: gate.me.actorId,
    title: field(fd, "title"),
    doc_type,
    person: field(fd, "person"),
  });
  if (!r.ok) return r;
  revalidatePath("/people");
  revalidatePath("/content");
  return { ok: true, message: r.message, id: r.id };
}
