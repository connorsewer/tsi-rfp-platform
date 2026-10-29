"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { useUndo } from "@/components/shell/undo";
import {
  addExhibitsFromLibrary,
  putBackExhibitAction,
  takeOffExhibitAction,
  tieExhibitAction,
  untieExhibitAction,
  uploadExhibits,
  uploadExhibitVersion,
  restoreExhibitVersion,
} from "@/app/rfps/[rfp_id]/exhibits/actions";

type Result = { ok: boolean; message: string };

/**
 * D-222: every exhibit act a page's button takes, each with the shared toast and Undo. Undo runs the
 * act's opposite (untie for tie, take off for an add, the version that was in use for a new one).
 */
export function useExhibitActs(rfpId: string, onDone?: () => void) {
  const router = useRouter();
  const { offer } = useUndo();
  const [pending, start] = useTransition();

  const after = (r: Result, undo?: () => Promise<Result>): boolean => {
    if (!r.ok) {
      toast.error(r.message);
      return false;
    }
    if (undo) offer({ message: r.message, undo: async () => { const u = await undo(); router.refresh(); onDone?.(); return u; } });
    else toast(r.message);
    router.refresh();
    onDone?.();
    return true;
  };

  /** Each added exhibit comes off the RFP again; its file is kept. */
  const takeOffAll = (ids: readonly string[]) => async (): Promise<Result> => {
    let last: Result = { ok: true, message: "Removed from this RFP." };
    for (const id of ids) {
      last = await takeOffExhibitAction(rfpId, id);
      if (!last.ok) return last;
    }
    return ids.length === 1 ? last : { ok: true, message: `${ids.length} exhibits taken off this RFP.` };
  };

  return {
    pending,
    tie: (exhibit_id: string, requirement_id: string) =>
      start(async () => void after(await tieExhibitAction(rfpId, exhibit_id, requirement_id), () => untieExhibitAction(rfpId, exhibit_id, requirement_id))),
    untie: (exhibit_id: string, requirement_id: string) =>
      start(async () => void after(await untieExhibitAction(rfpId, exhibit_id, requirement_id), () => tieExhibitAction(rfpId, exhibit_id, requirement_id))),
    takeOff: (exhibit_id: string) => start(async () => void after(await takeOffExhibitAction(rfpId, exhibit_id), () => putBackExhibitAction(rfpId, exhibit_id))),
    restore: (exhibit_id: string, version_id: string, in_use: string) =>
      start(async () => void after(await restoreExhibitVersion(rfpId, exhibit_id, version_id), () => restoreExhibitVersion(rfpId, exhibit_id, in_use))),
    fromLibrary: (content_item_ids: string[], requirement_id: string | null, done: (ok: boolean) => void) =>
      start(async () => {
        const r = await addExhibitsFromLibrary(rfpId, content_item_ids, requirement_id);
        const ids = "exhibit_id" in r && r.exhibit_id ? [r.exhibit_id] : [];
        done(after(r, ids.length && content_item_ids.length === 1 ? takeOffAll(ids) : undefined));
      }),
    upload: (form: FormData, done: (r: Result) => void) =>
      start(async () => {
        const r = await uploadExhibits(rfpId, form);
        done(r);
        if (r.ok) after(r, takeOffAll(r.exhibit_ids ?? []));
        else if (r.exhibit_ids?.length) router.refresh();
      }),
    newVersion: (form: FormData, in_use: string, done: (r: Result) => void) =>
      start(async () => {
        const exhibit_id = String(form.get("exhibit_id") ?? "");
        const r = await uploadExhibitVersion(rfpId, form);
        done(r);
        if (r.ok) after(r, () => restoreExhibitVersion(rfpId, exhibit_id, in_use));
      }),
  };
}
