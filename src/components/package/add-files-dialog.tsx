"use client";

import { RecordsAs } from "@/components/tsi/human-act";
import {FilePlus2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { formatDateTime } from "@/components/rfp/dates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ADD_FILES_NOTE_MAX, UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_MB, formatBytes } from "@/lib/ingest/upload-limits";
import { FilePicker } from "@/components/tsi/file-picker";
import { actorName } from "@/lib/shell/people";
import type { AddFilesActionResult } from "@/app/rfps/[rfp_id]/package/actions";
import { useZone } from "@/components/shell/zone";
import { UNDO_TOAST_MS } from "@/components/shell/undo";
import { FormError } from "@/components/tsi/form-error";
import { SubmitButton } from "@/components/tsi/submit-button";
import { ReadTheRfpAgain } from "@/components/extract/read-the-rfp-again";
import { pickedBytes, pickedKey } from "@/lib/ingest/picked-files";
import { ANSWER_FIELD, type FileAnswer, type FileChoice, guessAnswer, listsRequirements, SIGNET } from "@/lib/ingest/file-answer";
import { ROUND_FIELD, ROUND_MAX, ROUND_MIN, validRound } from "@/lib/ingest/file-roles";
import { FileAnswerSelect } from "./file-answer-select";
import { NO_EARLIER, ReplacesSelect, type ReplaceCandidate } from "./replaces-select";
import { guessReplaces, REPLACES_FIELD } from "@/lib/ingest/replaces-names";
import { isKind } from "@/lib/ingest/file-roles";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

const TEXT_LINE: Record<string, string> = {
  read: "Text read",
  no_text: "Stored. No text found, so it may be a scan",
  not_readable: "Stored. This format has no text to read",
  failed: "Stored. The text could not be read",
  kept: "Kept without reading",
};

/**
 * Package › Files: add an addendum or a reissued form to an RFP that already exists. A file
 * with the same name as one already here replaces it (the earlier copy is kept). Nothing is
 * inventoried here; the result says to run the inventory, and the person starts it.
 */
export function AddFilesDialog({
  rfpId,
  actorId,
  submit,
  defaultNote,
  asLink,
  hasRequirements = false,
  reread,
  earlier = [],
  replace,
  undo,
}: {
  rfpId: string;
  actorId: string;
  submit: (rfp_id: string, formData: FormData) => Promise<AddFilesActionResult>;
  /** Prefills the note, e.g. the name of a file the inventory suspects is missing. */
  defaultNote?: string;
  /** A quiet text trigger for a line of a list, instead of the toolbar button. */
  asLink?: boolean;
  /** Requirements are already read: a file ticked to read waits for Read the RFP again. */
  hasRequirements?: boolean;
  /** Read the RFP again, offered in the result when a ticked file waits for it. A writer's act. */
  reread?: (rfp_id: string, anyway?: boolean) => Promise<{ ok: boolean; message: string; anyway?: boolean }>;
  /** D-524: the files a new one may replace (no later file replaces them yet). Replaces shows only when there are some. */
  earlier?: ReplaceCandidate[];
  /** D-524: change what an added file replaces, after it is added (package_file_replaces, with its Undo). */
  replace?: (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string }>;
  /** Undo of adding these files from the result (package_files_remove), and the toast's Undo of that. */
  undo?: { remove: (rfp_id: string, batch: string) => Promise<{ ok: boolean; message: string; batch?: string }>; again: (rfp_id: string, batch: string) => Promise<{ ok: boolean; message: string }> };
}) {
  const zone = useZone();
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  // D-384: the person's answer to "What is this file?", by pickedKey. Item 4 S1: a file not in the map is Signet's to decide
  // after reading (its name guess is shown, never sent), so nothing is required before Add.
  const [answers, setAnswers] = useState<Record<string, FileChoice>>({});
  const [round, setRound] = useState("");
  // D-524: the person's "Replaces" by pickedKey; a file not in the map shows Signet's guess from the names.
  const [replacing, setReplacing] = useState<Record<string, string>>({});
  const [result, setResult] = useState<AddFilesActionResult | null>(null);
  const [pending, start] = useTransition();
  const [undoError, setUndoError] = useState<string | null>(null);
  const router = useRouter();
  const bytes = pickedBytes(files);
  const tooBig = bytes > UPLOAD_LIMIT_BYTES;
  const answerOf = (f: File): FileChoice => answers[pickedKey(f)] ?? SIGNET;
  const pressed = files.map(answerOf).filter((a): a is FileAnswer => a !== SIGNET);
  const help = answersHelp(files.length, pressed.filter(listsRequirements), hasRequirements, pressed.length < files.length);
  const needsYear = files.some((f) => answerOf(f) === "earlier_round");
  const yearOk = validRound(Number(round));
  const done = result?.ok === true;
  const guessOf = (f: File, background: boolean) =>
    guessReplaces(
      f.name,
      earlier.map((c) => ({ package_item_id: c.id, original_filename: c.name, normalized_display_name: c.name, version_status: c.background ? "reference" : "current", supersedes_package_item_id: null })),
      { background },
    ) ?? NO_EARLIER;
  const replacesOf = (f: File, key: string) => {
    const a = answerOf(f);
    return replacing[key] ?? guessOf(f, a !== SIGNET && isKind(a));
  };

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setResult(null);
      setFiles([]);
      setAnswers({});
      setReplacing({});
      setRound("");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {asLink ? (
        <DialogTrigger className={cn(LINK_ALONE, "text-meta")}>Add files</DialogTrigger>
      ) : (
        <DialogTrigger render={<Button variant="outline" />}>
          <FilePlus2 aria-hidden />
          Add files
        </DialogTrigger>
      )}
      <DialogContent className="max-h-[85vh] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{done ? "Added to the RFP" : "Add files to the RFP"}</DialogTitle>
          {!done && files.length > 0 && <DialogDescription>Press a role to change it.</DialogDescription>}
        </DialogHeader>

        {done && result ? (
          <div className="grid gap-4 text-table" role="status">
            <ul className="grid gap-2">
              {result.added?.map((f, i) => (
                <li key={`${f.name}-${i}`} className="grid gap-0.5 border-b border-border pb-2 last:border-b-0 last:pb-0">
                  <span className="font-semibold break-all">{f.name}</span>
                  <span className="text-muted-foreground">
                    {f.replaces
                      ? f.identical
                        ? `Same bytes as the copy added ${formatDateTime(f.replaces, zone)}. Kept as a resend.`
                        : f.replaces_name && f.replaces_name !== f.name
                          ? `Replaces “${f.replaces_name}”.`
                          : `Replaces the copy added ${formatDateTime(f.replaces, zone)}.`
                      : "New to this RFP."}{" "}
                    {TEXT_LINE[f.text]}. {f.text === "kept" ? "" : f.background ? `Background: ${f.background}. No requirements added.` : f.read_for_requirements === true ? "Its requirements are added to the list." : f.read_for_requirements === false ? "No requirements added." : ""}
                  </span>
                  {f.reason && <span className="text-pretty text-muted-foreground">{f.reason}</span>}
                  {/* D-524 (Design): a guess is changeable after it is sent too, here, not only from the file's pencil. */}
                  {replace && earlier.length > 0 && !f.identical && (
                    <ChangeReplaces rfpId={rfpId} file={f} earlier={earlier} replace={replace} onChanged={(name) => setResult((r) => (r ? { ...r, added: r.added?.map((x) => (x.id === f.id ? { ...x, replaces: name ? (x.replaces ?? "") : null, replaces_name: name } : x)) } : r))} />
                  )}
                </li>
              ))}
            </ul>
            {result.attested && (
              <p className="rounded-sm bg-surface-subtle px-3 py-2 text-pretty">
                {actorName(result.attested.by)} attested this package on {formatDateTime(result.attested.at, zone)}, before these arrived, so they are not part of that attestation and they are not inventoried yet. Attest
                again once you have checked them.
              </p>
            )}
            {result.waits_for_read_again && (
              <div className="grid gap-2 rounded-sm bg-surface-subtle px-3 py-2">
                <p className="text-pretty">
                  {result.added?.filter((f) => f.read_for_requirements === true).length === 1 ? "Its requirements are" : "Their requirements are"} added to the list the next time you press Read the RFP again.
                </p>
                {reread && (
                  <div>
                    <ReadTheRfpAgain rfpId={rfpId} reread={reread} variant="outline" onDone={() => onOpenChange(false)} />
                  </div>
                )}
              </div>
            )}
            <p className="text-pretty">
              {result.inventory_started
                ? `The inventory is running again so the new ${result.added?.length === 1 ? "file is" : "files are"} typed.`
                : `Next, run the inventory again from the Files header so the new ${result.added?.length === 1 ? "file is" : "files are"} typed.`}
            </p>
            {undoError && <FormError>{undoError}</FormError>}
            <DialogFooter>
              {undo && result.batch && (
                <Button
                  type="button"
                  variant="outline"
                  pending={pending}
                  onClick={() => {
                    const batch = result.batch!;
                    setUndoError(null);
                    start(async () => {
                      const r = await undo.remove(rfpId, batch);
                      if (!r.ok) {
                        setUndoError(r.message);
                        return;
                      }
                      const again = r.batch;
                      toast(r.message, { duration: UNDO_TOAST_MS, ...(again ? { action: { label: "Undo", onClick: () => void undo.again(rfpId, again).then((u) => (toast(u.message), router.refresh())) } } : {}) });
                      onOpenChange(false);
                      router.refresh();
                    });
                  }}
                >
                  Undo
                </Button>
              )}
              <Button type="button" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (tooBig) return;
              const formData = new FormData(event.currentTarget);
              start(async () => {
                const next = await submit(rfpId, formData);
                setResult(next);
                if (next.ok) router.refresh();
              });
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="add-files">Files</Label>
              <FilePicker
                id="add-files"
                name="files"
                multiple
                required
                describedBy="add-files-help"
                invalid={tooBig}
                onFiles={setFiles}
                row={(file, key) => {
                  const answer = answerOf(file);
                  const replaces = replacesOf(file, key);
                  return (
                    <div className="order-last grid basis-full gap-2 pb-1">
                      <input type="hidden" name={ANSWER_FIELD} value={answer} />
                      <input type="hidden" name={REPLACES_FIELD} value={earlier.length ? (replaces === NO_EARLIER ? "" : replaces) : ""} />
                      {/* Item 4 S1: a role a person presses to change, never a required Choose. */}
                      <FileAnswerSelect
                        value={answer}
                        keepUnread
                        signet="adding"
                        guess={guessAnswer(file.name, hasRequirements)}
                        look="link"
                        aria-label={`What is ${file.name}? Change it`}
                        onChange={(a) => setAnswers((prev) => ({ ...prev, [key]: a }))}
                      />
                      {/* D-524: in view, since a wrong guess stops the earlier file being read. Shown once the RFP has files. */}
                      {earlier.length > 0 && (
                        <div className="grid gap-1">
                          <span className="text-meta text-muted-foreground">Replaces</span>
                          <ReplacesSelect value={replaces} onChange={(v) => setReplacing((prev) => ({ ...prev, [key]: v }))} candidates={earlier} background={answer !== SIGNET && isKind(answer)} aria-label={`What ${file.name} replaces`} />
                        </div>
                      )}
                    </div>
                  );
                }}
              />
              {tooBig ? (
                <FormError id="add-files-help" className="text-meta">
                  {`${formatBytes(bytes)} picked. Up to ${UPLOAD_LIMIT_MB} MB goes in one batch, so add these in smaller groups.`}
                </FormError>
              ) : (
              <p id="add-files-help" className="text-meta text-muted-foreground">
                {`Any type, up to ${UPLOAD_LIMIT_MB} MB together.`}
              </p>
              )}
              {help && <p className="text-meta text-pretty text-muted-foreground">{help}</p>}
            </div>
            {needsYear && (
              <div className="grid gap-1.5">
                <Label htmlFor="add-files-round">Year of the earlier round</Label>
                <Input
                  id="add-files-round"
                  name={ROUND_FIELD}
                  type="number"
                  inputMode="numeric"
                  min={ROUND_MIN}
                  max={ROUND_MAX}
                  required
                  value={round}
                  onChange={(e) => setRound(e.target.value)}
                  className="w-28"
                  placeholder="2023"
                  aria-describedby="add-files-round-help"
                  autoComplete="off"
                />
                <p id="add-files-round-help" className="text-meta text-muted-foreground">Asked once for this batch. The Version column shows it, like Earlier round · 2023.</p>
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="add-files-note">Note</Label>
              <Input id="add-files-note" name="note" maxLength={ADD_FILES_NOTE_MAX} defaultValue={defaultNote?.slice(0, ADD_FILES_NOTE_MAX)} placeholder="Addendum 2" autoComplete="off" aria-describedby="add-files-note-help" />
              <p id="add-files-note-help" className="text-meta text-muted-foreground">
                Optional. Kept on the record with each file.
              </p>
            </div>
            {result && !result.ok && (
              <FormError>
                {result.message}
              </FormError>
            )}
            <DialogFooter className="sm:flex-wrap sm:items-center">
              {/* Live while the pick is too big; a press stays here and focuses the files, whose red line says why. */}
              <SubmitButton missing={tooBig ? "The files are over the limit." : needsYear && !yearOk ? "Add the year of the earlier round." : null} hint={false} keys={null} primary={false} pending={pending} className="max-sm:order-last">
                Add to package
              </SubmitButton>
              {/* Directly under the button: on a phone's reversed column the button goes last (top) and this sits under it. */}
              <RecordsAs actorName={actorName(actorId)} className="basis-full text-meta sm:order-last sm:text-right" />
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The line under the files, only when it says something: what waits for Read the RFP again, or that nothing will be listed.
 * `signets`: some file is Signet's to decide, so whether it is listed is known only after reading.
 */
function answersHelp(picked: number, listed: FileAnswer[], hasRequirements: boolean, signets: boolean): string | null {
  if (picked === 0 || (signets && listed.length === 0)) return null;
  if (!hasRequirements) return listed.length === 0 ? "No file is the RFP itself, so no requirements will be listed." : null;
  if (listed.length === 0) return null;
  const what = listed.length > 1 ? "These files are" : listed[0] === "terms" ? "The contract is" : "The RFP is";
  return `${what} added to the requirements the next time you press Read the RFP again.`;
}

/** D-524: change what one just-added file replaces, from the result. The same act as the pencil's, with its Undo. */
function ChangeReplaces({
  rfpId,
  file,
  earlier,
  replace,
  onChanged,
}: {
  rfpId: string;
  file: { id: string; name: string; replaces_name: string | null; background?: string };
  earlier: ReplaceCandidate[];
  replace: (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string }>;
  onChanged: (name: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const now = earlier.find((c) => c.name === file.replaces_name)?.id ?? NO_EARLIER;
  const [value, setValue] = useState(now);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  if (!open)
    return (
      <span>
        <button type="button" className={cn(LINK_ALONE, "text-meta")} onClick={() => setOpen(true)}>
          {file.replaces_name ? "Change what it replaces" : "Say it replaces an earlier file"}
        </button>
      </span>
    );
  return (
    <div className="grid gap-2">
      <ReplacesSelect value={value} onChange={setValue} candidates={earlier} background={!!file.background} self={file.id} aria-label={`What ${file.name} replaces`} />
      {error && <FormError className="text-meta">{error}</FormError>}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          pending={pending}
          onClick={() => {
            const fd = new FormData();
            fd.set("package_item_id", file.id);
            fd.set(REPLACES_FIELD, value === NO_EARLIER ? "" : value);
            setError(null);
            start(async () => {
              const r = await replace(rfpId, fd);
              if (!r.ok) return setError(r.message);
              onChanged(value === NO_EARLIER ? null : (earlier.find((c) => c.id === value)?.name ?? null));
              setOpen(false);
              router.refresh();
            });
          }}
        >
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
