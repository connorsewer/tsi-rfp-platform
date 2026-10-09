"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { addPerson, addSubjectArea, markLeft, markRejoined, removeSubjectArea, renameSubjectArea, setAreaPerson, updatePerson, type AreaKey } from "@/lib/people/directory";
import { addLibraryDocument } from "@/lib/library/document-upload";
import { turnOff } from "@/lib/auth/accounts";
import { bulkAssignOwner } from "@/lib/library/bulk";
import { areaEntries } from "@/lib/library/owner";
import { operator, superAdmin } from "@/lib/shell/me";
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
});
const area = (fd: FormData): AreaKey => ({ domain: field(fd, "domain"), subject: field(fd, "subject") || null, line_of_business: field(fd, "line_of_business") || null });

export async function savePerson(fd: FormData): Promise<PeopleActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const id = field(fd, "person_id");
  const db = getDb();
  const p = person(fd);
  // G-08: giving someone an operator's address, or taking it away, would make or unmake an operator.
  if (emailTouchesList(id ? personEmail(db, id) : null, p.email, operatorEmails())) {
    const op = await operator();
    if (!op.ok) return op;
  }
  return refresh(id ? updatePerson(db, { ...p, person_id: id, actor_id: gate.me.actorId }) : addPerson(db, { ...p, actor_id: gate.me.actorId }));
}

/**
 * Someone new, named from a picker (the RFP's owner, lead and writer): they go on the roster with
 * just a name, and their title and email can be added on People later. Hands back their id so
 * the picker can assign them in the same save.
 */
export async function addPersonFromPicker(fd: FormData): Promise<PeopleActionResult & { person_id?: string }> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const r = addPerson(getDb(), { name: field(fd, "name"), actor_id: gate.me.actorId });
  if (!r.ok) return r;
  revalidatePath("/", "layout");
  return { ok: true, message: r.message, person_id: r.person_id };
}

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

export async function setAreaCover(fd: FormData): Promise<PeopleActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const role = field(fd, "role");
  if (role !== "primary" && role !== "backup") return { ok: false, message: "Choose owner or backup." };
  const db = getDb();
  const a = area(fd);
  const person_id = field(fd, "person_id") || null;
  const r = setAreaPerson(db, { ...a, role, person_id, actor_id: gate.me.actorId });
  // Audit A5-20: a new owner can take over the topic's entries the old owner held, or nobody did.
  if (!r.ok || role !== "primary" || !person_id || field(fd, "move_entries") !== "1") return refresh(r);
  const ids = areaEntries(db).of(a.domain, field(fd, "move_from") || null);
  if (!ids.length) return refresh(r);
  const moved = bulkAssignOwner(db, { ids, owner_id: person_id, actor_id: gate.me.actorId, reason: `New owner of ${a.subject ?? a.domain.replace(/_/g, " ")} on People.` });
  return refresh({ ok: true, message: moved.ok ? `${r.message} ${moved.message}` : r.message });
}

export async function createSubjectArea(fd: FormData): Promise<PeopleActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return refresh(addSubjectArea(getDb(), { ...area(fd), owner_id: field(fd, "owner_id"), backup_id: field(fd, "backup_id") || null, actor_id: gate.me.actorId }));
}

export async function renameArea(fd: FormData): Promise<PeopleActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return refresh(renameSubjectArea(getDb(), { ...area(fd), to: field(fd, "to"), actor_id: gate.me.actorId }));
}

export async function removeArea(fd: FormData): Promise<PeopleActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return refresh(removeSubjectArea(getDb(), { ...area(fd), actor_id: gate.me.actorId }));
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
