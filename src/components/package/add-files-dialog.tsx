"use client";

import { RecordsAs } from "@/components/tsi/human-act";
import {FilePlus2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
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
import { FormError } from "@/components/tsi/form-error";
import { SubmitButton } from "@/components/tsi/submit-button";
import { ReadTheRfpAgain } from "@/components/extract/read-the-rfp-again";
import { REQUIREMENTS_FIELD } from "@/lib/ingest/requirements-choice";
import { pickedBytes } from "@/lib/ingest/picked-files";
import { isTicked, RequirementsTick, requirementsHelp, type Ticks } from "./requirements-choice";
import { isBackgroundPick, KindDisclosure, kindHelp, KindPick, kindOf, type Kinds } from "./file-kind";
import { KEEP_UNREAD, ROUND_FIELD, ROUND_MAX, ROUND_MIN, validRound } from "@/lib/ingest/file-roles";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

const TEXT_LINE: Record<string, string> = {
  read: "Text read",
  no_text: "Stored. No text found, so it may be a scan",
  not_readable: "Stored. This format has no text to read",
  failed: "Stored. The text couldn't be read",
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
  reread?: (rfp_id: string) => Promise<{ ok: boolean; message: string }>;
}) {
  const zone = useZone();
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [ticks, setTicks] = useState<Ticks>({});
  const [kinds, setKinds] = useState<Kinds>({});
  const [kindsOpen, setKindsOpen] = useState(false);
  const [round, setRound] = useState("");
  const [result, setResult] = useState<AddFilesActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const bytes = pickedBytes(files);
  const tooBig = bytes > UPLOAD_LIMIT_BYTES;
  const background = files.filter((f) => isBackgroundPick(kinds, f));
  const help = requirementsHelp(files.filter((f) => !isBackgroundPick(kinds, f)), ticks, hasRequirements);
  const needsYear = files.some((f) => kindOf(kinds, f) === "earlier_round");
  const yearOk = validRound(Number(round));
  const done = result?.ok === true;

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setResult(null);
      setFiles([]);
      setTicks({});
      setKinds({});
      setKindsOpen(false);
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
          <DialogTitle>{done ? "Added to the package" : "Add files to the package"}</DialogTitle>
          {!done && (
            <DialogDescription>
              For an addendum, answers to vendor questions or a reissued form. A file with the same name as one already here replaces it, and the earlier copy is kept.
            </DialogDescription>
          )}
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
                        : `Replaces the copy added ${formatDateTime(f.replaces, zone)}.`
                      : "New to this package."}{" "}
                    {TEXT_LINE[f.text]}. {f.text === "kept" ? "" : f.background ? `Background: ${f.background}. Requirements not listed.` : f.read_for_requirements === true ? "Requirements listed." : f.read_for_requirements === false ? "Requirements not listed." : ""}
                  </span>
                  {f.reason && <span className="text-pretty text-muted-foreground">{f.reason}</span>}
                </li>
              ))}
            </ul>
            {result.attested && (
              <p className="rounded-sm bg-surface-subtle px-3 py-2 text-pretty">
                {actorName(result.attested.by)} attested this package on {formatDateTime(result.attested.at, zone)}, before these arrived, so they aren&rsquo;t part of that attestation and they aren&rsquo;t inventoried yet. Attest
                again once you&rsquo;ve checked them.
              </p>
            )}
            {result.waits_for_read_again && (
              <div className="grid gap-2 rounded-sm bg-surface-subtle px-3 py-2">
                <p className="text-pretty">
                  Requirements were already read, so {result.added?.filter((f) => f.read_for_requirements === true).length === 1 ? "the file you ticked is" : "the files you ticked are"} read the next time the RFP is read
                  again.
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
            <DialogFooter>
              <Button type="button" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="grid gap-4"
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
                row={(file, key) => (
                  <>
                    <KindPick file={file} kind={kindOf(kinds, file)} open={kindsOpen} onChange={(k) => setKinds((prev) => ({ ...prev, [key]: k }))} />
                    {isBackgroundPick(kinds, file) ? (
                      <>
                        <span className="shrink-0 text-meta text-muted-foreground">{kindOf(kinds, file) === KEEP_UNREAD ? "Kept without reading" : "Read, not listed"}</span>
                        <input type="hidden" name={REQUIREMENTS_FIELD} value="0" />
                      </>
                    ) : (
                      <RequirementsTick file={file} ticked={isTicked(ticks, file, hasRequirements)} onChange={(on) => setTicks((prev) => ({ ...prev, [key]: on }))} />
                    )}
                  </>
                )}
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
              {files.length > 0 && <KindDisclosure open={kindsOpen} onToggle={() => setKindsOpen((o) => !o)} chosen={background.length} />}
              {help && <p className="text-meta text-pretty text-muted-foreground">{help}</p>}
              {kindHelp(background.length) && <p className="text-meta text-pretty text-muted-foreground">{kindHelp(background.length)}</p>}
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
            <DialogFooter className="items-center">
              <RecordsAs actorName={actorName(actorId)} className="mr-auto text-meta" />
              {/* Live while the pick is too big; a press stays here and focuses the files, whose red line says why. */}
              <SubmitButton missing={tooBig ? "The files are over the limit." : needsYear && !yearOk ? "Add the year of the earlier round." : null} hint={false} keys={null} primary={false} pending={pending}>
                Add to package
              </SubmitButton>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
