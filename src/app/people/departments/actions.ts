"use server";

import { serverAction } from "@/lib/actions/server";

/**
 * D-409. A department's page: move, re-date or take back one of its open items, and copy a reminder (nothing is sent).
 * Each is defined once in `lib/people/department-ask-actions.ts`, and Ask runs the same definitions.
 */
const field = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

export const moveDepartmentItem = serverAction("department_ask_move", (fd: FormData) => ({ department_ask_id: field(fd, "department_ask_id"), to_department_id: field(fd, "to_department_id") }));
export const changeDepartmentItemDue = serverAction("department_ask_due", (fd: FormData) => ({ department_ask_id: field(fd, "department_ask_id"), due: field(fd, "due") }));
export const takeBackDepartmentItem = serverAction("department_ask_take_back", (fd: FormData) => ({ department_ask_id: field(fd, "department_ask_id") }));
export const copyDepartmentReminder = serverAction("department_reminder_copy", (fd: FormData) => ({ department_id: field(fd, "department_id") }));
