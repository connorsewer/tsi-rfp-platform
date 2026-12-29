"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { clearEvidenceCache } from "@/components/evidence/evidence-panel";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

type Result = { ok: boolean; message: string };
type Run = (rfp_id: string, requirement_id?: string) => Promise<Result>;

/** Writes the next version from the current library, then shows it as the latest. */
function useRedraft(rfpId: string, requirementId: string, run: Run) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const redraft = (after?: () => void) =>
    start(async () => {
      const r = await run(rfpId, requirementId);
      if (r.ok) toast(r.message);
      else toast.error(r.message);
      clearEvidenceCache();
      after?.();
      // The new draft is the latest version: drop a pinned ?version=.
      const url = new URL(window.location.href);
      if (url.searchParams.has("version")) {
        url.searchParams.delete("version");
        router.replace(`${url.pathname}?${url.searchParams}`, { scroll: false });
      } else if (!r.ok) router.refresh();
    });
  return { pending, redraft };
}

/**
 * A new draft for an answer that already has one: the sent-back, stale-source and changed-source
 * notes all say "redraft it". It writes the next version from the current library; every earlier
 * version stays. It costs a model call, so the press in More opens this question, with the cost,
 * and Redraft in it runs.
 */
export function RedraftConfirm({ rfpId, requirementId, label, version, cost, run, open, onOpenChange }: { rfpId: string; requirementId: string; label: string; version: number; cost: string | null; run: Run; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { pending, redraft } = useRedraft(rfpId, requirementId, run);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Redraft {label}?</AlertDialogTitle>
          <AlertDialogDescription>
            This writes version {version + 1} from the current library{cost ? `, for ${cost}` : ""}. Version {version} stays.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button pending={pending} onClick={() => redraft(() => onOpenChange(false))}>
            Redraft
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
