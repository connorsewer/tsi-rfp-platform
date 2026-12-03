"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { setWordStandingAction } from "@/app/rfps/[rfp_id]/drafting/actions";
import { useUndo } from "@/components/shell/undo";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";
import { useCanWrite } from "@/components/shell/who-can";
import { clearEvidenceCache } from "./evidence-cache";

/**
 * D-591. Under a writer's words in an answer's evidence: Take back, or Put back once taken back. The toast's Undo
 * runs the other, so either is one press away from where it was.
 */
export function WriterWordStanding({ rfpId, wordId, takenBack }: { rfpId: string; wordId: string; takenBack: boolean }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  const canWrite = useCanWrite();
  const set = (back: boolean) =>
    start(async () => {
      const r = await setWordStandingAction(rfpId, wordId, back);
      clearEvidenceCache();
      router.refresh();
      if (!r.ok) return void toast.error(r.message);
      offer({
        message: r.message,
        undo: async () => {
          const u = await setWordStandingAction(rfpId, wordId, !back);
          clearEvidenceCache();
          router.refresh();
          return u;
        },
      });
    });
  // A viewer sees no control for an act they cannot take (DESIGN.md); the Taken back row still says who did.
  if (!canWrite) return null;
  return (
    <button type="button" data-row={wordId} disabled={pending} onClick={() => set(!takenBack)} className={cn(LINK_ALONE, "self-start disabled:opacity-60")}>
      {takenBack ? "Put back" : "Take back"}
    </button>
  );
}
