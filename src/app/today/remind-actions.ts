"use server";

import { serverAction } from "@/lib/actions/server";

/** D-304: a reminder to an expert copied, recorded; nothing is sent. Defined once in `lib/review/reminder-actions.ts`. */
export const copyExpertReminder = serverAction("expert_reminder_copy", (fd: FormData) => ({ person_id: String(fd.get("person_id") ?? "") }));
