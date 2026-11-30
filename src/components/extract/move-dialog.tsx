"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useUndo } from "@/components/shell/undo";
import { FormError } from "@/components/tsi/form-error";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { headingWords } from "@/lib/extract/heading-words";
import { TOP_OF_LIST } from "@/lib/extract/top-of-list";
import { cn } from "@/lib/utils";
import { Segmented } from "@/components/tsi/sub-nav";

type Said = { ok: boolean; message: string; batch?: string };
export type MoveAct = (rfp_id: string, formData: FormData) => Promise<Said>;
export type MoveUndo = (rfp_id: string, batch: string) => Promise<{ ok: boolean; message: string }>;
export type MovePreviewAct = (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string }>;
export type MoveHeading = { id: string; source_label: string | null; text: string; heading_level: number | null };
type Place = "under" | "after";

/** The words a refusal uses to point at the other place (lib/extract/move.ts). */
const AFTER_HINT = '"After the section"';

/**
 * D-582. Move…, from the selection bar's More: one heading list with a switch above it, Under the heading (the end of
 * its section, one level deeper) or After the section (right after it, at its level), and Top of the list. A picked
 * heading brings its section unless "Move only the heading" is ticked. The line under the list says, before the press,
 * which rows move, where they land and their new levels; a refusal says the next move, as a button when it is the
 * other place. The move comes with Undo.
 */
export function MoveDialog({ rfpId, ids, headings, pickedHeading, move, unmove, preview, open, onOpenChange, onDone }: { rfpId: string; ids: string[]; headings: MoveHeading[]; pickedHeading: boolean; move: MoveAct; unmove?: MoveUndo; preview: MovePreviewAct; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const [place, setPlace] = useState<Place>("under");
  const [target, setTarget] = useState<string | null>(null);
  const [alone, setAlone] = useState(false);
  const [find, setFind] = useState("");
  const [said, setSaid] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, start] = useTransition();
  const [reading, read] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  const listId = useId();
  const picked = new Set(ids);
  const q = find.trim().toLowerCase();
  const shown = headings.filter((h) => !picked.has(h.id) && (!q || headingWords({ requirement_text: h.text, source_label: h.source_label }).toLowerCase().includes(q)));
  const top = target === TOP_OF_LIST;

  type Choice = { target: string | null; place: Place; alone: boolean };
  const fields = (c: Choice) => {
    const fd = new FormData();
    fd.set("requirement_ids", ids.join(","));
    fd.set("under", c.target ?? "");
    fd.set("place", c.target === TOP_OF_LIST ? "under" : c.place);
    fd.set("with_rows", c.alone ? "false" : "true");
    return fd;
  };

  // Each choice reads its line again; an answer to an older choice is dropped.
  const asked = useRef(0);
  const choose = (change: Partial<Choice>) => {
    const c = { target, place, alone, ...change };
    setTarget(c.target);
    setPlace(c.place);
    setAlone(c.alone);
    setSaid(null);
    if (!c.target) return;
    const n = ++asked.current;
    read(async () => {
      const r = await preview(rfpId, fields(c));
      if (n === asked.current) setSaid(r);
    });
  };

  const close = (o: boolean) => {
    onOpenChange(o);
    if (!o) {
      setTarget(null);
      setFind("");
      setSaid(null);
      setAlone(false);
      asked.current++;
    }
  };

  const go = () => {
    if (pending) return;
    if (!target) return setSaid({ ok: false, message: "Choose a heading, or Top of the list, first." });
    start(async () => {
      const r = await move(rfpId, fields({ target, place, alone }));
      if (!r.ok) {
        setSaid(r);
        return router.refresh();
      }
      const batch = r.batch;
      if (unmove && batch) offer({ message: r.message, undo: () => unmove(rfpId, batch) });
      else toast(r.message);
      close(false);
      onDone();
    });
  };

  const option = (selected: boolean) =>
    cn("flex min-h-9 w-full items-center rounded-sm px-2 text-left text-body outline-none hover:bg-surface-hover focus-visible:focus-ring pointer-coarse:min-h-11", selected && "bg-surface-selected");

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Move {ids.length === 1 ? "the row" : `${ids.length} rows`}</DialogTitle>
          <DialogDescription className="sr-only">Choose where the rows go, then Move.</DialogDescription>
        </DialogHeader>

        <Segmented
          label="Where"
          wide
          value={place}
          onValueChange={(p) => choose({ place: p })}
          options={[
            { value: "under", label: "Under the heading" },
            { value: "after", label: "After the section" },
          ]}
        />

        <Input type="search" autoFocus value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find…" aria-label="Find a heading" aria-controls={listId} />

        <div id={listId} role="listbox" aria-label="Headings" className="min-h-24 flex-1 overflow-y-auto rounded-md border border-border p-1">
          {!q && (
            <button type="button" role="option" aria-selected={top} className={option(top)} onClick={() => choose({ target: TOP_OF_LIST })}>
              Top of the list
            </button>
          )}
          {shown.length === 0 ? (
            <p className="px-2 py-1.5 text-meta text-muted-foreground">{headings.length ? "No heading has those words." : "To move rows under a heading, first mark a row as a heading."}</p>
          ) : (
            shown.map((h) => (
              <button key={h.id} type="button" role="option" aria-selected={target === h.id} className={option(target === h.id)} style={{ paddingLeft: `${0.5 + ((h.heading_level ?? 1) - 1)}rem` }} onClick={() => choose({ target: h.id })}>
                <span className="truncate">{headingWords({ requirement_text: h.text, source_label: h.source_label })}</span>
              </button>
            ))
          )}
        </div>

        {pickedHeading && (
          <label className="flex min-h-9 items-center gap-2 text-body pointer-coarse:min-h-11">
            <Checkbox checked={alone} onCheckedChange={(v) => choose({ alone: v === true })} />
            Move only the heading
          </label>
        )}

        <div aria-live="polite" className="min-h-10 text-table text-pretty">
          {reading && !said ? (
            <span className="text-muted-foreground">Reading what moves…</span>
          ) : said?.ok ? (
            <p>{said.message}</p>
          ) : said ? (
            <div className="flex flex-col items-start gap-1">
              <FormError>{said.message}</FormError>
              {place === "under" && !top && said.message.includes(AFTER_HINT) && (
                <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => choose({ place: "after" })}>
                  Use After the section
                </Button>
              )}
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button type="button" pending={pending} onClick={go}>
            Move
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
