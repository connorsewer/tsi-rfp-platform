"use client";

import { parseAsString, useQueryState } from "nuqs";
import { useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useUndo } from "@/components/shell/undo";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { moveFigureAction, putFigureAction, takeFigureOutAction } from "@/app/rfps/[rfp_id]/exhibits/actions";
import { canMove } from "@/lib/exhibits/figures";
import { exhibitFileUrl, type FigureInfo } from "@/lib/exhibits/read";
import { Figures, figureCaption, type FigureAnswer } from "./figure-slot";

/**
 * D-233: the graphic's acts, and the page's graphics handed down with the picture that takes them
 * (`FiguresProvider`). Where a graphic stands in the words is `./figure-slot`.
 */

export function FiguresProvider({ rfpId, figures, children }: { rfpId: string; figures: Record<string, FigureInfo>; children: ReactNode }) {
  return <Figures.Provider value={{ rfpId, figures, draw: Drawn }}>{children}</Figures.Provider>;
}

export { AnswerFigures, useFigures } from "./figure-slot";
type Result = { ok: boolean; message: string; after?: number | null };

/** The figure acts a graphic's buttons take, each with the shared toast and Undo (its opposite). */
export function useFigureActs(rfpId: string) {
  const router = useRouter();
  const { offer } = useUndo();
  const [pending, start] = useTransition();
  const after = (r: Result, undo: () => Promise<Result>) => {
    if (!r.ok) {
      toast.error(r.message);
      return false;
    }
    offer({ message: r.message, undo: async () => { const u = await undo(); router.refresh(); return u; } });
    router.refresh();
    return true;
  };
  return {
    pending,
    put: (requirementId: string, exhibitId: string, at: number | null, done?: (ok: boolean) => void) =>
      start(async () => {
        const ok = after(await putFigureAction(rfpId, requirementId, exhibitId, at), () => takeFigureOutAction(rfpId, requirementId, exhibitId));
        done?.(ok);
      }),
    /** Undo puts it back where it stood, which the act says. */
    takeOut: (requirementId: string, exhibitId: string, onDone?: () => void) =>
      start(async () => {
        const r: Result = await takeFigureOutAction(rfpId, requirementId, exhibitId);
        after(r, () => putFigureAction(rfpId, requirementId, exhibitId, r.after ?? null));
        onDone?.();
      }),
    move: (requirementId: string, exhibitId: string, way: "up" | "down") =>
      start(async () => void after(await moveFigureAction(rfpId, requirementId, exhibitId, way), () => moveFigureAction(rfpId, requirementId, exhibitId, way === "up" ? "down" : "up"))),
  };
}

function Drawn({ rfpId, f, answer }: { rfpId: string; f: FigureInfo; answer: FigureAnswer | null }) {
  const [, setEv] = useQueryState("ev", parseAsString);
  const acts = useFigureActs(rfpId);
  const open = () => void setEv(`exhibit:${f.exhibit_id}`);
  const caption = figureCaption(f);
  return (
    <figure data-figure={f.exhibit_id} className="flex flex-col gap-1.5">
      <button type="button" onClick={open} aria-label={`${caption}. Open the preview`} className="w-fit max-w-full overflow-hidden rounded-sm border border-border bg-surface outline-none focus-visible:focus-ring">
        {/* eslint-disable-next-line @next/next/no-img-element -- the RFP's own file, served by its route */}
        <img src={exhibitFileUrl(rfpId, f.exhibit_id, f.version_id)} alt={f.name} loading="lazy" className="block max-h-[28rem] w-auto max-w-full object-contain" />
      </button>
      {/* The caption on its line, the links on their own at every width (Design, #670). */}
      <figcaption className="flex flex-col gap-1 font-sans text-meta">
        <span className="min-w-0 break-words text-muted-foreground">{caption}</span>
        <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <button type="button" onClick={open} className={LINK_ALONE}>
            Preview
          </button>
          {answer?.canWrite && (
            <>
              {canMove(answer.text, f.exhibit_id, "up") && (
                <button type="button" disabled={acts.pending} onClick={() => acts.move(answer.requirementId, f.exhibit_id, "up")} className={LINK_ALONE}>
                  Move up
                </button>
              )}
              {canMove(answer.text, f.exhibit_id, "down") && (
                <button type="button" disabled={acts.pending} onClick={() => acts.move(answer.requirementId, f.exhibit_id, "down")} className={LINK_ALONE}>
                  Move down
                </button>
              )}
              <button type="button" disabled={acts.pending} onClick={() => acts.takeOut(answer.requirementId, f.exhibit_id)} className={LINK_ALONE}>
                Take it out
              </button>
            </>
          )}
        </span>
      </figcaption>
    </figure>
  );
}
