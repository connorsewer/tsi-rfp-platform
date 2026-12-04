"use server";

import { serverAction } from "@/lib/actions/server";

const field = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

export const setPersonAway = serverAction("person_set_away", (formData: FormData) => ({ person_id: field(formData, "person_id"), until: field(formData, "until") || null }));

export const nameDirectoryPerson = serverAction("directory_name_person", (formData: FormData) => ({ domain: field(formData, "domain"), subject: field(formData, "subject") || null, line_of_business: field(formData, "line_of_business") || null, role: field(formData, "role"), person_id: field(formData, "person_id") }));

/** A leaver's open questions go to whoever covers their area now, one owner change per RFP. */
export const moveLeaverWork = serverAction("people_move_leaver_work", (formData: FormData) => ({ person_id: field(formData, "person_id") }));
