"use client";

import { Paperclip, Upload } from "lucide-react";
import { parseAsString, useQueryState } from "nuqs";
import { useRef, useState } from "react";
import { Card } from "@/components/tsi/card";
import { EmptyState } from "@/components/tsi/empty-state";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { ExhibitView } from "@/lib/exhibits/read";
import { cn } from "@/lib/utils";
import { ACCEPT, KindIcon, typeWords, UploadDialog } from "./exhibits-view";
import type { QuestionOption } from "./requirement-find";
import { useExhibitActs } from "./use-exhibit-acts";

/**
 * D-222: exhibits on Draft > Answers. A File upload row gets a slot where a draft would be (a tied
 * exhibit fills it, and a filled slot counts as done); a written answer lists the exhibits tied to it
 * under the words, and its acts row carries Tie an exhibit.
 */

const ROW_BUTTON = "flex w-full items-center gap-2 px-4 py-2.5 text-left text-table outline-none hover:bg-surface-hover focus-visible:focus-ring";

/** "Exhibit 3 · PDF", with the other requirements it goes with. */
function exhibitLine(e: ExhibitView, here: string) {
  const also = e.ties.filter((t) => t.requirement_id !== here).map((t) => t.label);
  return `${e.number !== null ? `Exhibit ${e.number} · ` : ""}${typeWords(e)}${also.length ? ` · also on ${also.join(", ")}` : ""}`;
}

/** The exhibits not yet tied here, to pick one from. */
function PickList({ rows, onPick, disabled }: { rows: ExhibitView[]; onPick: (e: ExhibitView) => void; disabled?: boolean }) {
  if (rows.length === 0) return <p className="px-4 py-3 text-table text-muted-foreground">No other exhibits on this RFP yet.</p>;
  return (
    <ul aria-label="Exhibits on this RFP" className="divide-y divide-divider">
      {rows.map((e) => (
        <li key={e.exhibit_id}>
          <button type="button" disabled={disabled} onClick={() => onPick(e)} className={ROW_BUTTON}>
            <KindIcon kind={e.kind} />
            <span className="min-w-0 flex-1 truncate">{e.name}</span>
            <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{e.ties.length ? `on ${e.ties.map((t) => t.label).join(", ")}` : "Not used yet"}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** One tied exhibit: its name opens the preview; Untie, and Replace on a slot (a new version, used everywhere). */
function TiedRow({ rfpId, e, here, slot }: { rfpId: string; e: ExhibitView; here: string; slot?: boolean }) {
  const [, setEv] = useQueryState("ev", parseAsString);
  const acts = useExhibitActs(rfpId);
  const fileRef = useRef<HTMLInputElement>(null);
  const open = () => void setEv(`exhibit:${e.exhibit_id}`);
  return (
    <li className="flex items-center gap-3 px-4 py-3 text-table">
      <KindIcon kind={e.kind} />
      <span className="min-w-0 flex-1">
        <button type="button" onClick={open} title={e.name} className="line-clamp-2 block max-w-full break-words rounded-xs text-left font-medium outline-none hover:underline focus-visible:focus-ring">
          {e.name}
        </button>
        <span className="block text-meta text-muted-foreground">{exhibitLine(e, here)}</span>
      </span>
      <span className="flex flex-wrap items-center justify-end gap-x-3">
        <button type="button" onClick={open} className={LINK_ALONE}>
          Preview
        </button>
        {slot && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept={ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(ev) => {
                const file = ev.target.files?.[0];
                if (!file) return;
                const form = new FormData();
                form.set("exhibit_id", e.exhibit_id);
                form.set("file", file);
                acts.newVersion(form, e.version.version_id, () => {
                  if (fileRef.current) fileRef.current.value = "";
                });
              }}
            />
            <button type="button" disabled={acts.pending} onClick={() => fileRef.current?.click()} className={LINK_ALONE}>
              Replace
            </button>
          </>
        )}
        <button type="button" disabled={acts.pending} onClick={() => acts.untie(e.exhibit_id, here)} className={LINK_ALONE}>
          Untie
        </button>
      </span>
    </li>
  );
}

/** Draft > Answers on a File upload row: the slot where a draft would be. */
export function UploadSlot({ rfpId, req, tied, others, canWrite }: { rfpId: string; req: QuestionOption; tied: ExhibitView[]; others: ExhibitView[]; canWrite: boolean }) {
  const acts = useExhibitActs(rfpId);
  const [picking, setPicking] = useState(false);
  const [over, setOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const upload = (files: FileList | null) => {
    if (!files?.length) return;
    const form = new FormData();
    for (const f of files) form.append("files", f);
    form.set("requirement_id", req.requirement_id);
    acts.upload(form, () => {
      if (fileRef.current) fileRef.current.value = "";
    });
  };

  if (tied.length > 0)
    return (
      <Card title="File for this answer" meta={tied.length}>
        <ul className="divide-y divide-divider">
          {tied.map((e) => (canWrite ? <TiedRow key={e.exhibit_id} rfpId={rfpId} e={e} here={req.requirement_id} slot /> : <ReadRow key={e.exhibit_id} e={e} here={req.requirement_id} />))}
        </ul>
      </Card>
    );
  if (!canWrite)
    return (
      <Card title="File for this answer">
        <EmptyState icon={Paperclip} className="px-4" title="The buyer wants a file here, not written words." />
      </Card>
    );
  return (
    <Card title="File for this answer">
      <div
        onDragOver={(ev) => {
          ev.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(ev) => {
          ev.preventDefault();
          setOver(false);
          upload(ev.dataTransfer.files);
        }}
        className={cn("px-4", over && "bg-surface-selected")}
      >
        <EmptyState
          icon={Paperclip}
          title="The buyer wants a file here, not written words. Drop one on this card or choose it."
          action={
        <span className="flex flex-wrap items-center gap-x-4 gap-y-2 text-table">
          <input ref={fileRef} type="file" multiple accept={ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(ev) => upload(ev.target.files)} />
          <Button variant="outline" size="sm" pending={acts.pending} onClick={() => fileRef.current?.click()}>
            <Upload aria-hidden className="size-3.5" />
            Choose a file
          </Button>
          {others.length > 0 && (
            <button type="button" onClick={() => setPicking((p) => !p)} className={LINK_ALONE} aria-expanded={picking}>
              Pick from exhibits
            </button>
          )}
        </span>
          }
        />
      </div>
      {picking && (
        <div className="border-t border-divider">
          <PickList rows={others} disabled={acts.pending} onPick={(e) => acts.tie(e.exhibit_id, req.requirement_id)} />
        </div>
      )}
    </Card>
  );
}

function ReadRow({ e, here }: { e: ExhibitView; here: string }) {
  const [, setEv] = useQueryState("ev", parseAsString);
  return (
    <li className="flex items-center gap-3 px-4 py-3 text-table">
      <KindIcon kind={e.kind} />
      <span className="min-w-0 flex-1">
        <button type="button" onClick={() => void setEv(`exhibit:${e.exhibit_id}`)} title={e.name} className="block max-w-full truncate rounded-xs text-left font-medium outline-none hover:underline focus-visible:focus-ring">
          {e.name}
        </button>
        <span className="block text-meta text-muted-foreground">{exhibitLine(e, here)}</span>
      </span>
    </li>
  );
}

/** Under a written answer, only when something is tied: the exhibits that go with it. */
export function AnswerExhibits({ rfpId, here, tied, canWrite }: { rfpId: string; here: string; tied: ExhibitView[]; canWrite: boolean }) {
  if (tied.length === 0) return null;
  return (
    <Card title="Exhibits with this answer" meta={tied.length}>
      <ul className="divide-y divide-divider">{tied.map((e) => (canWrite ? <TiedRow key={e.exhibit_id} rfpId={rfpId} e={e} here={here} /> : <ReadRow key={e.exhibit_id} e={e} here={here} />))}</ul>
    </Card>
  );
}

/** In a written answer's acts row: pick one of the RFP's exhibits to go with this answer, or upload a new one tied to it. */
export function TieAnExhibit({ rfpId, req, others, questions, open: shown, onOpenChange }: { rfpId: string; req: QuestionOption; others: ExhibitView[]; questions: QuestionOption[]; /** Opened from a menu elsewhere: no link of its own. */ open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [own, setOwn] = useState(false);
  const [uploading, setUploading] = useState(false);
  // Opened from outside with nothing to pick from, it goes straight to the upload, as the link does.
  const open = (shown ?? own) && others.length > 0;
  const setOpen = onOpenChange ?? setOwn;
  const acts = useExhibitActs(rfpId, () => setOpen(false));
  return (
    <>
      {shown === undefined && (
        <button type="button" onClick={() => (others.length ? setOpen(true) : setUploading(true))} className={LINK_ALONE}>
          Tie an exhibit
        </button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Tie an exhibit to {req.label}</DialogTitle>
            <DialogDescription>It goes in with this answer, numbered where the response first refers to it.</DialogDescription>
          </DialogHeader>
          <div className="-mx-4 border-y border-divider">
            <PickList rows={others} disabled={acts.pending} onPick={(e) => acts.tie(e.exhibit_id, req.requirement_id)} />
          </div>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              setUploading(true);
            }}
            className={cn(LINK_ALONE, "w-fit text-table")}
          >
            Upload a new file instead
          </button>
        </DialogContent>
      </Dialog>
      <UploadDialog
        rfpId={rfpId}
        open={uploading || (!!shown && others.length === 0)}
        onOpenChange={(next) => {
          setUploading(next);
          if (!next && shown) setOpen(false);
        }}
        questions={questions}
        tieTo={req}
      />
    </>
  );
}
