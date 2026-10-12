"use server";

import { serverAction } from "@/lib/actions/server";

/**
 * D-022. The SME directory's three acts: mark someone away (or back), name an owner or backup
 * for a subject area that has none, and move a leaver's open questions to whoever covers their
 * area now. Each is defined once in `lib/people/directory-actions.ts` (WO-ask, conversion slice D).
 */

export interface DirectoryActionResult {
  ok: boolean;
  message: string;
}

const field = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

export const setPersonAway = serverAction("person_set_away", (formData: FormData) => ({ person_id: field(formData, "person_id"), until: field(formData, "until") || null }));

export const nameDirectoryPerson = serverAction("directory_name_person", (formData: FormData) => ({ domain: field(formData, "domain"), subject: field(formData, "subject") || null, line_of_business: field(formData, "line_of_business") || null, role: field(formData, "role"), person_id: field(formData, "person_id") }));

/** A leaver's open questions go to whoever covers their area now, one owner change per RFP. */
export const moveLeaverWork = serverAction("people_move_leaver_work", (formData: FormData) => ({ person_id: field(formData, "person_id") }));
