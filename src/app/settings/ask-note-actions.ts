"use server";

import { serverAction } from "@/lib/actions/server";

const text = (fd: FormData, key: string) => String(fd.get(key) ?? "");

/** D-215: notes for Ask, kept from Settings' own lists, through the same definitions Ask's cards press. */
export const addAskNote = serverAction("ask_note_add", (scope: string, formData: FormData) => ({ scope, text: text(formData, "text") }));
export const editAskNote = serverAction("ask_note_edit", (note_id: string, formData: FormData) => ({ note_id, text: text(formData, "text") }));
export const removeAskNote = serverAction("ask_note_remove", (note_id: string) => ({ note_id }));
