"use client";

import { TableProperties } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useCanWrite } from "@/components/shell/who-can";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { EmptyState } from "@/components/tsi/empty-state";
import { SuggestedTag } from "@/components/tsi/suggested-tag";
import { Segmented } from "@/components/tsi/sub-nav";
import { LINK_ALONE, LINK_INLINE } from "@/components/tsi/text-link";
import { usePhone } from "@/components/tsi/use-phone";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableGroupRow, TableHead, TableHeader, TableNorm, TableRow, usualOf } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import type { BuyerMatrixRow, Comply, MatrixLink } from "@/lib/export/matrix";
import { count } from "@/lib/format/count";
import { placeLead } from "@/lib/export/matrix-lead";
import { cn } from "@/lib/utils";
import { ROLE } from "@/lib/design/roles";

/**
 * D-298. Draft › Compliance matrix: every question and instruction the matrix can carry, under the
 * RFP's own headings, with where each is answered. The lead is the rows answered nowhere yet, so gaps
 * show while drafting. Each column says its norm once and marks only the rows that differ (rule 5):
 * a row that doesn't print, a Comply that isn't Yes. A row opens its acts beside the table (a bottom
 * sheet on a phone): its links, its notes, Comply and the print tick.
 */

type Said = { ok: boolean; message: string };
export type MatrixRowView = Omit<BuyerMatrixRow, "links"> & { links: (MatrixLink & { by: string })[]; suggested: { answered_by: string; ref: string }[] };

export interface MatrixActs {
  switchOn: (rfp_id: string, on: boolean, after_requirement_id?: string | null) => Promise<Said>;
  print: (rfp_id: string, requirement_id: string, print: boolean) => Promise<Said>;
  comply: (rfp_id: string, requirement_id: string, comply: Comply | null) => Promise<Said>;
  link: (rfp_id: string, requirement_id: string, answered_by: string) => Promise<Said>;
  unlink: (rfp_id: string, link_id: string) => Promise<Said>;
  draftNotes: (rfp_id: string) => Promise<Said>;
  editNote: (rfp_id: string, requirement_id: string, note_text: string, open?: number) => Promise<Said>;
  approveNote: (rfp_id: string, requirement_id: string, version: number) => Promise<Said>;
}

const COMPLY_WORD: Record<Comply, string> = { yes: "Yes", exception: "Yes, with exception" };
/** A Yes whose gate later went undecided or failed (D-271): it stays marked until a person sets Comply again. */
const STALE_WORD = "Yes, but its gate is not met";

/** One line of a row's state under its requirement: where it's answered, then its notes. */
function whereLine(r: MatrixRowView): string {
  const where =
    r.place === "question"
      ? "A question in the response"
      : r.place === "linked"
        ? `Answered by ${r.links.map((l) => l.ref).join(", ")}`
        : r.suggested.length
          ? `No answer yet · ${r.suggested.map((s) => s.ref).join(", ")} suggested`
          : r.place === "notes"
            ? "Answered by notes"
            : "No answer yet";
  const notes = r.kind === "instruction" && !r.links.length ? (r.note ? (r.note.status === "approved" ? "Notes approved" : "Notes waiting for approval") : "No notes yet") : null;
  return [where, notes, r.print ? null : "Left out of the matrix"].filter(Boolean).join(" · ");
}

export function MatrixView({
  rfpId,
  on,
  after,
  places,
  rows,
  answerers,
  toDraft,
  cost,
  drafting,
  acts,
}: {
  rfpId: string;
  on: boolean;
  after: { requirement_id: string; label: string } | null;
  places: { requirement_id: string; label: string }[];
  rows: MatrixRowView[];
  /** What a row can be linked to: the RFP's questions and headings, as the matrix names them. */
  answerers: { value: string; label: string }[];
  toDraft: number;
  cost: string | null;
  drafting: string | null;
  acts: MatrixActs;
}) {
  const canWrite = useCanWrite();
  const phone = usePhone();
  const [openId, setOpenId] = useState<string | null>(null);
  const open = rows.find((r) => r.id === openId) ?? null;
  const nowhere = rows.filter((r) => r.print && r.place === "none" && !r.links.length).length;
  const printing = rows.filter((r) => r.print).length;
  const usualComply = usualOf(rows.filter((r) => r.print).map((r) => r.comply ?? "unset"));
  // Comply's norm, said once in its header (and over the rows on a phone); only the rows that differ are marked.
  const normWord = usualComply === undefined ? undefined : usualComply === "unset" ? "Not set" : COMPLY_WORD[usualComply as keyof typeof COMPLY_WORD];

  const groups: { section: MatrixRowView["section"]; rows: MatrixRowView[] }[] = [];
  for (const r of rows) {
    const last = groups.at(-1);
    if (last && last.section?.requirement_id === r.section?.requirement_id) last.rows.push(r);
    else groups.push({ section: r.section, rows: [r] });
  }

  const panel = open && <RowPanel key={open.id} rfpId={rfpId} row={open} answerers={answerers} acts={acts} canWrite={canWrite} onClose={() => setOpenId(null)} />;

  // Off, the matrix is a preview behind one link, with no act that spends on it (DESIGN rule 3: the switch leads).
  const body = (
    <>
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="text-title-sm font-semibold text-balance">{placeLead(nowhere)}</p>
          {canWrite && (on || !!drafting) && <DraftNotes rfpId={rfpId} toDraft={toDraft} cost={cost} drafting={drafting} acts={acts} />}
        </div>
        <p className={ROLE.count}>
          {count(rows.length, "row")} · {printing} included{usualComply ? "" : " · Comply is set row by row"}
        </p>
      </div>
      <div className={cn("grid min-w-0 gap-6", open && !phone && "@3xl:grid-cols-[minmax(0,1fr)_20rem] @5xl:grid-cols-[minmax(0,1fr)_22.5rem]")}>
        <Table stack inset="none" className="min-w-0" norms={normWord ? [{ column: "Comply", usual: normWord, say: `Comply is ${normWord} unless the row shows a different answer` }] : undefined}>
          <TableHeader>
            <TableRow>
              <TableHead>Requirement</TableHead>
              {/* Comply's usual value is said once, here; with the row open beside the table, the column gives way and an exception reads under its row's words. */}
              <TableHead className={cn("w-44", open && "@max-7xl:hidden")} hide="3xl" norm={normWord}>
                Comply
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map((g, i) => (
              <GroupRows key={g.section?.requirement_id ?? `none-${i}`} label={g.section?.label ?? "Before the first heading"} rows={g.rows} openId={openId} onOpen={setOpenId} usualComply={usualComply} compact={!!open} />
            ))}
          </TableBody>
        </Table>
        {open && !phone && (
          // Beside the table from a 48rem pane; in a narrower pane (Ask docked) it sits above the table, in view.
          <aside aria-label={`Row ${open.ref}`} className="order-first min-w-0 border-b border-divider pb-6 @3xl:order-none @3xl:border-b-0 @3xl:border-l @3xl:pb-0 @3xl:pl-6">
            {panel}
          </aside>
        )}
      </div>
      {/* Below the side-by-side width, the row's acts open over the page. */}
      <Sheet open={!!open && phone} onOpenChange={(v) => !v && setOpenId(null)}>
        <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto px-4 pt-5 pb-8">
          {open && <SheetTitle className="sr-only">Row {open.ref}</SheetTitle>}
          {phone && panel}
        </SheetContent>
      </Sheet>
    </>
  );

  return (
    <div className="flex flex-col gap-5">
      <Switch rfpId={rfpId} on={on} after={after} places={places} acts={acts} canWrite={canWrite} />
      {on ? (
        body
      ) : (
        <details className="group/preview flex flex-col">
          <summary className={cn(LINK_ALONE, "w-fit cursor-pointer select-none group-open/preview:mb-5")}>See what it would show</summary>
          <div className="flex flex-col gap-5">{body}</div>
        </details>
      )}
    </div>
  );
}

function GroupRows({ label, rows, openId, onOpen, usualComply, compact }: { label: string; rows: MatrixRowView[]; openId: string | null; onOpen: (id: string) => void; usualComply: string | undefined; compact: boolean }) {
  return (
    <>
      <TableGroupRow colSpan={2} className="max-sm:border-b-0">
        {label}
      </TableGroupRow>
      {rows.map((r) => (
        <TableRow key={r.id} data-row={r.id} selected={r.id === openId} onOpen={() => onOpen(r.id)} className={cn(!r.print && "text-muted-foreground")}>
          <TableCell stack="lead" className="align-top whitespace-normal">
            <button type="button" className="block w-full min-w-0 text-left outline-none focus-visible:focus-ring" onClick={() => onOpen(r.id)}>
              <span className="line-clamp-2 text-pretty">
                {/* The row's own number leads its words at every width, so it never goes when a column gives way. */}
                <span className="font-mono text-meta text-muted-foreground">{r.ref} · </span>
                {r.requirement}
              </span>
              <span className={cn("mt-0.5 block text-meta text-muted-foreground", !r.links.length && r.place === "none" && r.print && "text-foreground")}>{whereLine(r)}</span>
              {/* With Comply's column gone (open beside the table, or on a phone), a Comply that isn't the norm reads here. */}
              {r.print && ((r.comply ?? "unset") !== usualComply || r.comply_stale) && <span className={cn("block text-meta text-muted-foreground", compact ? "" : "@3xl:hidden")}>Comply · {r.comply_stale ? STALE_WORD : r.comply ? COMPLY_WORD[r.comply] : "not set"}</span>}
            </button>
          </TableCell>
          <TableCell hide="3xl" className={cn("align-top", compact && "@max-7xl:hidden")}>
            {!r.print ? (
              <span className="text-meta text-tertiary">Left out</span>
            ) : (
              <TableNorm usual={(r.comply ?? "unset") === usualComply && !r.comply_stale} quiet={usualComply === "yes"} word={r.comply ? COMPLY_WORD[r.comply] : "Not set"}>
                {r.comply_stale ? (
                  <span className="text-meta text-foreground">{STALE_WORD}</span>
                ) : r.comply === "exception" ? (
                  <span className="inline-flex h-5 items-center rounded-xs border border-border-strong px-1.5 text-label-xs">Yes, with exception</span>
                ) : (
                  <span className="text-meta">{r.comply ? COMPLY_WORD[r.comply] : "Not set"}</span>
                )}
              </TableNorm>
            )}
          </TableCell>
        </TableRow>
      ))}
    </>
  );
}

function useAct() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (act: () => Promise<Said>, after?: () => void) =>
    start(async () => {
      const r = await act();
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      after?.();
      router.refresh();
    });
  return { pending, run };
}

/** The switch, once on the page: off, it says when a matrix is worth having; on, where it prints, and the place can change. */
function Switch({ rfpId, on, after, places, acts, canWrite }: { rfpId: string; on: boolean; after: { requirement_id: string; label: string } | null; places: { requirement_id: string; label: string }[]; acts: MatrixActs; canWrite: boolean }) {
  const { pending, run } = useAct();
  const [moving, setMoving] = useState(false);
  const END = "__end";
  // D-332: rule 10's one sentence and one act, the act under the sentence at every width.
  if (!on)
    return (
      <div className="border-b border-divider pb-4">
        <EmptyState
          icon={TableProperties}
          title="The response has no compliance matrix."
          body="Include it only when the buyer asks for one."
          action={
            canWrite ? (
              <Button variant="outline" disabled={pending} onClick={() => run(() => acts.switchOn(rfpId, true))}>
                Include a compliance matrix
              </Button>
            ) : undefined
          }
        />
      </div>
    );
  return (
    <div className="flex flex-col gap-2 border-b border-divider pb-4 text-table">
      <p className="text-pretty">
        <span className="font-semibold">In the response</span>
        <span className="text-muted-foreground">, {after ? `after ${after.label}` : "at the end"}. </span>
        {canWrite && !moving && (
          <>
            <button type="button" className={LINK_INLINE} onClick={() => setMoving(true)}>
              Change where it goes
            </button>
            <span className="text-muted-foreground"> · </span>
            <button type="button" className={LINK_INLINE} disabled={pending} onClick={() => run(() => acts.switchOn(rfpId, false))}>
              Remove the matrix
            </button>
          </>
        )}
      </p>
      {moving && (
        <div className="flex max-w-xl flex-wrap items-center gap-2">
          <ChoiceSelect
            aria-label="Put the matrix after"
            value={after?.requirement_id ?? END}
            onValueChange={(v) => run(() => acts.switchOn(rfpId, true, v === END ? null : v), () => setMoving(false))}
            options={[...places.map((p) => ({ value: p.requirement_id, label: `After ${p.label}` })), { value: END, label: "At the end of the response" }]}
            className="min-w-0 flex-1 basis-64"
          />
          <Button variant="ghost" size="sm" onClick={() => setMoving(false)}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

/** One run for every printing instruction nothing answers yet, with its cost beside it (D-182). */
function DraftNotes({ rfpId, toDraft, cost, drafting, acts }: { rfpId: string; toDraft: number; cost: string | null; drafting: string | null; acts: MatrixActs }) {
  const { pending, run } = useAct();
  if (drafting)
    return (
      <span role="status" className="inline-flex items-center gap-1.5 text-table text-activity">
        <Spinner className="size-3.5" /> Drafting notes · {drafting}
      </span>
    );
  if (!toDraft) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {cost && <span className="text-meta text-muted-foreground">Cost: {cost}</span>}
      <Button disabled={pending} onClick={() => run(() => acts.draftNotes(rfpId))}>
        Draft notes for {count(toDraft, "row")}
      </Button>
    </span>
  );
}

const LABEL = "text-table font-semibold";

function RowPanel({ rfpId, row: r, answerers, acts, canWrite, onClose }: { rfpId: string; row: MatrixRowView; answerers: { value: string; label: string }[]; acts: MatrixActs; canWrite: boolean; onClose: () => void }) {
  const phone = usePhone();
  const { pending, run } = useAct();
  const [picking, setPicking] = useState(false);
  const [pick, setPick] = useState("");
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(r.note?.text ?? "");
  const notesCount = r.kind === "instruction" && !r.links.length;
  const notesWaiting = r.note?.status === "drafted";
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-meta text-muted-foreground">{[r.section?.label, r.ref].filter(Boolean).join(" · ")}</p>
          <h2 className="mt-1 text-body text-pretty">{r.requirement}</h2>
        </div>
        <Button variant="ghost" size="sm" className={cn(phone && "hidden")} onClick={onClose}>
          Close
        </Button>
      </div>

      <section className="flex flex-col gap-2" aria-label="Where answered">
        <h3 className={LABEL}>Where answered</h3>
        {r.kind === "question" && !r.links.length && <p className="text-table text-muted-foreground">It is a question in the response, so it answers itself.</p>}
        {r.kind === "instruction" && !r.links.length && !r.suggested.length && <p className="text-table text-muted-foreground">No question asks this yet. Link one, or say how TSI meets it in notes.</p>}
        {r.links.map((l) => (
          <div key={l.link_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-table">
            <span className="inline-flex h-6 items-center rounded-xs border border-border px-1.5">{l.ref}</span>
            <span className="text-meta text-muted-foreground">Linked by {l.by}</span>
            {canWrite && (
              <button type="button" className={cn(LINK_INLINE, "inline-flex items-center text-meta pointer-coarse:min-h-11")} disabled={pending} onClick={() => run(() => acts.unlink(rfpId, l.link_id))}>
                Remove link
              </button>
            )}
          </div>
        ))}
        {r.suggested.map((s) => (
          <div key={s.answered_by} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-table">
            <span className="inline-flex h-6 items-center gap-1.5 rounded-xs border border-dashed border-border-strong px-1.5">
              {s.ref} <SuggestedTag />
            </span>
            {canWrite && (
              <Button variant="outline" size="sm" disabled={pending} onClick={() => run(() => acts.link(rfpId, r.id, s.answered_by))}>
                Link
              </Button>
            )}
          </div>
        ))}
        {canWrite &&
          (picking ? (
            <div className="flex flex-wrap items-center gap-2">
              <ChoiceSelect aria-label="Question or heading that answers this row" value={pick} onValueChange={setPick} options={answerers.filter((a) => a.value !== r.id)} placeholder="Choose a question or heading" className="min-w-0 flex-1 basis-56" />
              <Button variant="outline" size="sm" disabled={pending} onClick={() => (pick ? run(() => acts.link(rfpId, r.id, pick), () => setPicking(false)) : toast.error("Choose the question or heading that answers this row."))}>
                Link
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setPicking(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <button type="button" className={cn(LINK_INLINE, "inline-flex items-center self-start text-table pointer-coarse:min-h-11")} onClick={() => setPicking(true)}>
              {r.links.length || r.suggested.length ? "Connect another question" : "Connect a question"}
            </button>
          ))}
      </section>

      {(notesCount || r.note) && (
        <section className="flex flex-col gap-2" aria-label="Notes">
          <h3 className={LABEL}>
            Notes <span className="font-normal text-muted-foreground">· {r.note ? (r.note.status === "approved" ? `approved by ${r.note.approved_by}` : "waiting for approval") : "none yet"}</span>
          </h3>
          <p className="text-meta text-muted-foreground">Notes are used only when no question is linked to the row. The latest notes print, approved or not.</p>
          {editing ? (
            <>
              <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} aria-label="Notes" />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={pending} onClick={() => run(() => acts.editNote(rfpId, r.id, text, r.note?.version), () => setEditing(false))}>
                  Save notes
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
              </div>
            </>
          ) : (
            <>
              {r.note && <p className={cn("rounded-sm border px-3 py-2 text-table text-pretty whitespace-pre-line", notesWaiting ? "border-dashed border-border-strong" : "border-border")}>{r.note.text}</p>}
              {canWrite && (
                <div className="flex flex-wrap gap-2">
                  {notesWaiting && (
                    <Button size="sm" disabled={pending} onClick={() => run(() => acts.approveNote(rfpId, r.id, r.note!.version))}>
                      Approve notes
                    </Button>
                  )}
                  <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                    {r.note ? "Edit" : "Write notes"}
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      <section className="flex flex-col gap-2" aria-label="Comply">
        <h3 className={LABEL}>Comply</h3>
        {canWrite ? (
          <Segmented<"yes" | "exception" | "unset">
            label="Comply"
            value={r.comply ?? "unset"}
            onValueChange={(v) => run(() => acts.comply(rfpId, r.id, v === "unset" ? null : v))}
            options={[
              { value: "yes", label: "Yes" },
              { value: "exception", label: "Yes, with exception" },
              { value: "unset", label: "Not set" },
            ]}
          />
        ) : (
          <p className="text-table">{r.comply ? COMPLY_WORD[r.comply] : "Not set"}</p>
        )}
        <p className="text-meta text-muted-foreground">{r.comply_hold ?? "With an exception, the buyer also sees the notes. The matrix never shows only No."}</p>
      </section>

      <section className="flex flex-col gap-1" aria-label="Include">
        <label className="flex items-center gap-2 text-table pointer-coarse:min-h-11">
          <Checkbox checked={r.print} disabled={!canWrite} onCheckedChange={(v) => canWrite && run(() => acts.print(rfpId, r.id, v === true))} />
          Include this row in the matrix
        </label>
        <p className="text-meta text-muted-foreground">{r.print_default ? "Included rows go in the response the buyer receives. Most mandatory, scored and requested rows are included. Dates and instructions to bidders are usually not included." : "Set by hand on this row."}</p>
      </section>
    </div>
  );
}
