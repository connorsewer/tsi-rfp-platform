"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { addPerson, addSubjectArea, markLeft, markRejoined, removeSubjectArea, renameSubjectArea, setAreaPerson, updatePerson, type AreaKey } from "@/lib/people/directory";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { adminRefusal } from "@/lib/shell/admin-gate";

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
const refresh = <T extends { ok: boolean }>(r: T) => {
  if (r.ok) revalidatePath("/", "layout");
  return { ok: r.ok, message: (r as unknown as PeopleActionResult).message };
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
  const refused = await adminRefusal();
  if (refused) return refused;
  const id = field(fd, "person_id");
  return refresh(id ? updatePerson(getDb(), { ...person(fd), person_id: id, actor_id: DEMO_ACTOR_ID }) : addPerson(getDb(), { ...person(fd), actor_id: DEMO_ACTOR_ID }));
}

export async function setPersonLeft(fd: FormData): Promise<PeopleActionResult> {
  const refused = await adminRefusal();
  if (refused) return refused;
  const input = { person_id: field(fd, "person_id"), actor_id: DEMO_ACTOR_ID };
  return refresh(field(fd, "left") === "0" ? markRejoined(getDb(), input) : markLeft(getDb(), input));
}

export async function setAreaCover(fd: FormData): Promise<PeopleActionResult> {
  const refused = await adminRefusal();
  if (refused) return refused;
  const role = field(fd, "role");
  if (role !== "primary" && role !== "backup") return { ok: false, message: "Choose owner or backup." };
  return refresh(setAreaPerson(getDb(), { ...area(fd), role, person_id: field(fd, "person_id") || null, actor_id: DEMO_ACTOR_ID }));
}

export async function createSubjectArea(fd: FormData): Promise<PeopleActionResult> {
  const refused = await adminRefusal();
  if (refused) return refused;
  return refresh(addSubjectArea(getDb(), { ...area(fd), owner_id: field(fd, "owner_id"), backup_id: field(fd, "backup_id") || null, actor_id: DEMO_ACTOR_ID }));
}

export async function renameArea(fd: FormData): Promise<PeopleActionResult> {
  const refused = await adminRefusal();
  if (refused) return refused;
  return refresh(renameSubjectArea(getDb(), { ...area(fd), to: field(fd, "to"), actor_id: DEMO_ACTOR_ID }));
}

export async function removeArea(fd: FormData): Promise<PeopleActionResult> {
  const refused = await adminRefusal();
  if (refused) return refused;
  return refresh(removeSubjectArea(getDb(), { ...area(fd), actor_id: DEMO_ACTOR_ID }));
}
