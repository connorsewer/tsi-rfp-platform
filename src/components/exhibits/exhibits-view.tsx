"use client";

import { Check, FileText, Image as ImageIcon, Paperclip, Search, Upload, X } from "lucide-react";
import { parseAsString, useQueryState } from "nuqs";
import { useRef, useState } from "react";
import { useCanWrite } from "@/components/shell/who-can";
import { Avatar } from "@/components/tsi/avatar";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { EmptyState } from "@/components/tsi/empty-state";
import { FilePicker } from "@/components/tsi/file-picker";
import { FormError } from "@/components/tsi/form-error";
import { Optional } from "@/components/tsi/form-field";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ExhibitView } from "@/lib/exhibits/read";
import { cn } from "@/lib/utils";
import { RequirementFind, type QuestionOption } from "./requirement-find";
import { useExhibitActs } from "./use-exhibit-acts";

/** The library documents Add from the library offers: id, title and one line of what it is. */
export interface LibraryOption {
  content_item_id: string;
  title: string;
  meta: string;
  /** D-141: "Restricted: a client reference with named contacts", when the library marked it. */
  restricted?: string;
}

/** The file types an exhibit takes, for the picker (`EXHIBIT_ACCEPT` in lib/exhibits/store). */
export const ACCEPT = ".pdf,.docx,.doc,.xlsx,.xls,.pptx,.png,.jpg,.jpeg,.csv,.txt";

export const KindIcon = ({ kind, className }: { kind: ExhibitView["kind"]; className?: string }) =>
  kind === "image" ? <ImageIcon aria-hidden className={cn("size-4 shrink-0 text-muted-foreground", className)} /> : <FileText aria-hidden className={cn("size-4 shrink-0 text-muted-foreground", className)} />;

export const typeWords = (e: Pick<ExhibitView, "kind" | "ext">) => (e.kind === "pdf" ? "PDF" : e.kind === "image" ? "Image" : e.ext ? e.ext.slice(1).toUpperCase() : "File");

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" });

type Show = "all" | "tied" | "loose";

/**
 * D-222. The RFP's Exhibits view: one table of TSI's own files for this response, numbered by where the
 * response first refers to them, each tied to the requirements it answers. A row opens the file in the
 * evidence panel, the pane Triage previews its pages in.
 */
export function ExhibitsView({ rfpId, rows, questions, library, names }: { rfpId: string; rows: ExhibitView[]; questions: QuestionOption[]; library: LibraryOption[]; names: Record<string, string> }) {
  const [ev, setEv] = useQueryState("ev", parseAsString);
  const [up, setUp] = useState(false);
  const [lib, setLib] = useState(false);
  const [show, setShow] = useState<Show>("all");
  const [find, setFind] = useState("");
  const canWrite = useCanWrite();
  // D-233: a graphic inside an answer is used there; one used nowhere is "not used yet".
  const unused = (e: ExhibitView) => e.ties.length === 0 && e.in_answers.length === 0;
  const loose = rows.filter(unused).length;
  const answerOnly = rows.filter((e) => e.number === null).length;
  const needle = find.trim().toLowerCase();
  const shown = rows.filter((e) => (show === "all" || (show === "tied" ? !unused(e) : unused(e))) && (!needle || e.name.toLowerCase().includes(needle)));
  const nameOf = (actor: string) => names[actor] ?? actor;

  const acts = canWrite && (
    <span className="ml-auto flex items-center gap-2">
      <button type="button" onClick={() => setLib(true)} className={cn(LINK_ALONE, "text-table")}>
        Add from the library
      </button>
      <Button variant="outline" onClick={() => setUp(true)}>
        <Upload aria-hidden />
        Upload files
      </Button>
    </span>
  );
  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      {rows.length === 0 ? (
        <div className="px-4 @xl:px-7">
          <EmptyState
            icon={Paperclip}
            title="No exhibits yet. TSI's own files for this response land here, each tied to the requirement it answers."
            // While the RFP has no exhibits, Upload files is the page's primary (rule 10); once there are some it is the toolbar's secondary.
            action={
              canWrite && (
                <Button onClick={() => setUp(true)}>
                  <Upload aria-hidden />
                  Upload files
                </Button>
              )
            }
            secondary={
              canWrite && (
                <button type="button" onClick={() => setLib(true)} className={cn(LINK_ALONE, "text-table")}>
                  Add from the library
                </button>
              )
            }
          />
        </div>
      ) : (
        <>
          <div className="flex shrink-0 flex-col gap-3 px-4 pt-4 pb-3 @xl:px-7">
            <p className="text-table text-muted-foreground tabular-nums">
              <span className="text-foreground">{rows.length - answerOnly === 1 ? "1 exhibit" : `${rows.length - answerOnly} exhibits`}</span>
              {answerOnly > 0 && <> · {answerOnly === 1 ? "1 graphic only in an answer" : `${answerOnly} graphics only in answers`}</>}
              {loose > 0 && (
                <>
                  {" "}
                  · <span className="font-semibold whitespace-nowrap text-foreground">{loose} not used yet</span>
                </>
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <ChoiceSelect
                aria-label="Show"
                value={show}
                onValueChange={(v) => setShow(v as Show)}
                options={[
                  // D-233: with graphics only in answers, "All" counts them with the exhibits, so the line above adds up to it.
                  { value: "all", label: answerOnly > 0 ? `All · ${rows.length}` : `All exhibits · ${rows.length}` },
                  { value: "tied", label: `Used · ${rows.length - loose}` },
                  { value: "loose", label: `Not used yet · ${loose}` },
                ]}
                className="h-7 w-auto"
              />
              <label className="relative">
                <span className="sr-only">Find an exhibit</span>
                <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find" className="h-7 w-52 pl-7 @max-xl:w-36" />
              </label>
              {acts}
            </div>
          </div>
          <Table scroll="pane" fixed inset="page" frameClassName="border-t border-border" aria-label="Exhibits">
            <TableHeader sticky>
              <TableRow>
                <TableHead className="w-[64px] @max-2xl:w-[48px]">
                  No.
                </TableHead>
                <TableHead className="w-auto">Exhibit</TableHead>
                <TableHead className="w-[200px] @max-xl:w-[112px]">Used on</TableHead>
                <TableHead hide="3xl" className="w-[170px]">
                  Type
                </TableHead>
                <TableHead hide="2xl" className="w-[230px]">
                  Added
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((e) => (
                <TableRow key={e.exhibit_id} data-row={e.exhibit_id} selected={ev === `exhibit:${e.exhibit_id}`} onOpen={() => void setEv(`exhibit:${e.exhibit_id}`)}>
                  <TableCell top className="text-muted-foreground tabular-nums">
                    {e.number ?? <span aria-label="No number: only in an answer">–</span>}
                  </TableCell>
                  <TableCell top className="max-w-0">
                    <span className="flex min-w-0 items-center gap-2">
                      <KindIcon kind={e.kind} />
                      <button type="button" onClick={() => void setEv(`exhibit:${e.exhibit_id}`)} title={e.name} className="block min-w-0 truncate rounded-xs text-left font-medium outline-none hover:underline focus-visible:focus-ring">
                        {e.name}
                      </button>
                    </span>
                  </TableCell>
                  <TableCell top className="max-w-0 tabular-nums">
                    {unused(e) ? (
                      <span className="font-semibold">Not used yet</span>
                    ) : (
                      <span className="flex min-w-0 flex-col @xl:flex-row @xl:flex-wrap @xl:gap-x-2">
                        {e.ties.map((t) => (
                          <a key={t.requirement_id} href={`/rfps/${rfpId}/drafting?requirement=${t.requirement_id}`} className={cn(LINK_ALONE, "w-fit")}>
                            {t.label}
                          </a>
                        ))}
                        {e.in_answers.map((t) => (
                          <a key={`in-${t.requirement_id}`} href={`/rfps/${rfpId}/drafting?requirement=${t.requirement_id}`} className={cn(LINK_ALONE, "w-fit")}>
                            {t.label} in the answer
                          </a>
                        ))}
                      </span>
                    )}
                  </TableCell>
                  <TableCell top hide="3xl" className="truncate text-muted-foreground">
                    {typeWords(e)}
                    {e.versions > 1 ? ` · version ${e.version.n}` : ""}
                  </TableCell>
                  <TableCell top hide="2xl" className="max-w-0">
                    <span className="flex min-w-0 items-center gap-2">
                      <Avatar name={nameOf(e.added_by)} size="sm" />
                      <span className="truncate">
                        {nameOf(e.added_by).split(" ")[0]} · {day(e.added_at)}
                        {e.from_library && <span className="text-muted-foreground"> · from the library</span>}
                      </span>
                    </span>
                  </TableCell>
                </TableRow>
              ))}
              {shown.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-muted-foreground">
                    No exhibit matches.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </>
      )}
      {canWrite && <UploadDialog rfpId={rfpId} open={up} onOpenChange={setUp} questions={questions} />}
      {canWrite && <LibraryDialog rfpId={rfpId} open={lib} onOpenChange={setLib} library={library} />}
    </div>
  );
}

/** Upload files: the shared file picker, and an optional requirement to tie them to. */
export function UploadDialog({ rfpId, open, onOpenChange, questions, tieTo }: { rfpId: string; open: boolean; onOpenChange: (o: boolean) => void; questions: QuestionOption[]; tieTo?: QuestionOption }) {
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [req, setReq] = useState<QuestionOption | null>(tieTo ?? null);
  const acts = useExhibitActs(rfpId);
  const close = (o: boolean) => {
    onOpenChange(o);
    if (!o) {
      setError(null);
      setReq(tieTo ?? null);
    }
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle>Upload exhibits</DialogTitle>
          <DialogDescription>TSI&rsquo;s own files for this response: certificates, financial statements, sample reports. PDF, Word, Excel, PowerPoint or an image, up to 50 MB.</DialogDescription>
        </DialogHeader>
        <form
          ref={form}
          className="grid min-w-0 gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            if (!fd.getAll("files").some((f) => typeof f !== "string" && f.size > 0)) return setError("Pick a file first.");
            if (req) fd.set("requirement_id", req.requirement_id);
            acts.upload(fd, (r) => (r.ok ? close(false) : setError(r.message)));
          }}
        >
          <FilePicker id="exhibit-files" name="files" multiple accept={ACCEPT} label="Choose files" invalid={!!error} onFiles={() => setError(null)} />
          <div className="grid min-w-0 gap-1.5">
            <p className="text-table font-medium">
              Tie to a requirement <Optional />
            </p>
            {req ? (
              <p className="flex items-center gap-2 text-table">
                <span className="font-medium tabular-nums">{req.label}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{req.text}</span>
                {!tieTo && (
                  <button type="button" aria-label={`Don't tie to ${req.label}`} onClick={() => setReq(null)} className="grid size-6 place-items-center rounded-xs text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring">
                    <X aria-hidden className="size-3.5" />
                  </button>
                )}
              </p>
            ) : (
              <RequirementFind questions={questions} onPick={setReq} />
            )}
          </div>
        </form>
        <DialogFooter className="items-center">
          {error && <FormError inline>{error}</FormError>}
          <Button onClick={() => form.current?.requestSubmit()} pending={acts.pending}>
            Upload
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Add from the library: the library's documents, picked with check marks. The RFP gets its own copy. */
export function LibraryDialog({ rfpId, open, onOpenChange, library, tieTo }: { rfpId: string; open: boolean; onOpenChange: (o: boolean) => void; library: LibraryOption[]; tieTo?: string }) {
  const [find, setFind] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const acts = useExhibitActs(rfpId);
  const needle = find.trim().toLowerCase();
  const shown = library.filter((d) => !needle || d.title.toLowerCase().includes(needle)).slice(0, 40);
  const close = (o: boolean) => {
    onOpenChange(o);
    if (!o) {
      setPicked([]);
      setFind("");
      setError(null);
    }
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle>Add from the library</DialogTitle>
          <DialogDescription>The library&rsquo;s documents and images. The file stays in the library; this RFP gets its own copy.</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-2">
          <label className="relative">
            <span className="sr-only">Find a library document</span>
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find by name" className="pl-7" />
          </label>
          {shown.length === 0 ? (
            <p className="text-table text-muted-foreground">{library.length ? "No library document matches." : "The library has no documents yet."}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-divider rounded-sm border border-border">
              {shown.map((d) => {
                const on = picked.includes(d.content_item_id);
                return (
                  <li key={d.content_item_id}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      onClick={() => {
                        setError(null);
                        setPicked((p) => (on ? p.filter((x) => x !== d.content_item_id) : [...p, d.content_item_id]));
                      }}
                      className="flex w-full items-start gap-2.5 px-2.5 py-2 text-left text-table outline-none hover:bg-surface-hover focus-visible:focus-ring"
                    >
                      <span aria-hidden className={cn("mt-0.5 grid size-4 shrink-0 place-items-center rounded-xs border", on ? "border-ink bg-ink text-on-primary" : "border-border-strong")}>
                        {on && <Check className="size-3" strokeWidth={3} />}
                      </span>
                      <span className="flex min-w-0 flex-col">
                        <span className="font-medium break-words">{d.title}</span>
                        <span className="text-meta text-muted-foreground">{d.meta}</span>
                        {d.restricted && <span className="text-meta text-ink">{d.restricted}</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <DialogFooter className="items-center">
          {error && <FormError inline>{error}</FormError>}
          <Button
            pending={acts.pending}
            onClick={() => (picked.length ? acts.fromLibrary(picked, tieTo ?? null, (ok) => ok && close(false)) : setError("Pick a document first."))}
          >
            {picked.length > 1 ? `Add ${picked.length} exhibits` : picked.length ? "Add 1 exhibit" : "Add exhibits"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
