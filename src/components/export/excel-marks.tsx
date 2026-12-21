"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useUndo } from "@/components/shell/undo";
import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import type { MarkBackView } from "@/lib/export/marks-back";
import type { SheetMark } from "@/lib/export/sheet-mark-words";

export type { MarkBackView };

type Said = { ok: boolean; message: string };

/**
 * D-593. The marks a person changed in a working copy. Each one is offered, never set: a mark is a person's word on what the
 * buyer reads (D-451), so a person presses Use this mark, or Use all. Each press saves at once, with Undo on its notice that
 * puts back the mark the row had.
 */
export function ExcelMarks({
  rfpId,
  marks,
  canWrite,
  mark,
  clear,
}: {
  rfpId: string;
  marks: MarkBackView[];
  canWrite: boolean;
  mark: (rfpId: string, requirementId: string, mark: SheetMark) => Promise<Said>;
  clear: (rfpId: string, requirementId: string) => Promise<Said>;
}) {
  const router = useRouter();
  const { offer } = useUndo();
  const [busy, setBusy] = useState(false);
  const pressing = useRef(false);
  const waiting = marks.filter((m) => m.now !== m.mark);

  // Undo puts back each row's mark from before the press, or takes the mark off a row that had none.
  const putBack = async (rows: MarkBackView[]): Promise<Said> => {
    let failed: string | null = null;
    for (const r of rows) {
      const said = await (r.now ? mark(rfpId, r.requirement_id, r.now) : clear(rfpId, r.requirement_id)).catch((): Said => ({ ok: false, message: "That did not undo. Reload the page and try again." }));
      if (!said.ok) failed ??= said.message;
    }
    router.refresh();
    return failed ? { ok: false, message: failed } : { ok: true, message: rows.length === 1 ? `${rows[0].label} is back as it was.` : `${rows.length} marks are back as they were.` };
  };
  const use = async (rows: MarkBackView[]) => {
    if (pressing.current) return;
    pressing.current = true;
    setBusy(true);
    const done: MarkBackView[] = [];
    let failed: string | null = null;
    for (const r of rows) {
      const said = await mark(rfpId, r.requirement_id, r.mark).catch((): Said => ({ ok: false, message: "That did not save. Reload the page and try again." }));
      if (said.ok) done.push(r);
      else failed ??= said.message;
    }
    pressing.current = false;
    setBusy(false);
    if (failed) toast.error(failed);
    if (done.length) offer({ message: done.length === 1 ? `${done[0].label} is marked ${done[0].word}.` : `${done.length} marks used from the file.`, undo: () => putBack(done) });
    router.refresh();
  };

  return (
    <Card
      id="marks-in-file"
      title="Marks in the file"
      actions={
        canWrite && waiting.length > 1 ? (
          <Button type="button" variant="outline" size="sm" aria-busy={busy} className="pointer-coarse:min-h-11" onClick={() => void use(waiting)}>
            Use all {waiting.length}
          </Button>
        ) : undefined
      }
      bodyClassName="flex flex-col gap-3 p-4"
    >
      <ul className="flex flex-col gap-3">
        {marks.map((m) => {
          const used = m.now === m.mark;
          return (
            <li key={`${m.sheet}!${m.cell}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-l-2 border-border-strong pl-3 text-table">
              <span className="flex min-w-0 flex-col gap-1">
                <span className="text-meta text-tertiary">
                  {m.sheet} › {m.cell} ·{" "}
                  <TextLink inline href={`/rfps/${rfpId}/drafting?requirement=${encodeURIComponent(m.requirement_id)}`}>
                    {m.label}
                  </TextLink>
                </span>
                <span className="text-pretty">
                  {used ? (
                    <>Marked {m.word}.</>
                  ) : (
                    <>
                      The file says {m.word}.{" "}
                      {m.now_word ? (m.changed_since ? `Signet has ${m.now_word}, chosen after the copy was made.` : `Signet has ${m.now_word}.`) : "Signet has no mark yet."}
                    </>
                  )}
                </span>
              </span>
              {canWrite && !used && (
                <Button type="button" variant="outline" size="sm" aria-busy={busy} className="pointer-coarse:min-h-11" onClick={() => void use([m])}>
                  Use this mark
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
