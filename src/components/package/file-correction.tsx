"use client";

import { Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { VERSION_STATUS } from "@/lib/domain/enums";
import { KEEP_UNREAD, RFP_FILE_TYPES, ROUND_MAX, ROUND_MIN, backgroundKind, isKind, validRound } from "@/lib/ingest/file-roles";
import { answerFields, answerOf, listsRequirements, SIGNET, type FileChoice } from "@/lib/ingest/file-answer";
import { FileAnswerSelect } from "./file-answer-select";
import { Input } from "@/components/ui/input";
import { FormError } from "@/components/tsi/form-error";
import { Tip } from "@/components/tsi/tip";
import { RecordsAs } from "@/components/tsi/human-act";
import { actorName } from "@/lib/shell/people";
import { REPLACES_FIELD } from "@/lib/ingest/replaces-names";
import { NO_EARLIER, ReplacesSelect, replaceable, type ReplaceCandidate } from "./replaces-select";

export interface FileValues {
  package_item_id: string;
  name: string;
  document_type: string;
  version_status: string;
  required_for_response: boolean;
  /** What the person chose: read for requirements, not, or null when the app decides by type. */
  requirements_source: boolean | null;
  /** Whether requirements are read from it now, the app's choice included. */
  reads_requirements: boolean;
  /** The year of an earlier round, when it has one. */
  round: number | null;
  /** Item 4 S1: nobody answered for this file (no live correction, Read left to the app), so its answer is Signet's. */
  by_signet: boolean;
}

// Background is a role, not a version: the answer sets it.
const VERSION_OPTIONS = VERSION_STATUS.filter((v) => v !== "reference").map((v) => ({ value: v, label: label(v) }));
const REQUIRED_OPTIONS = [
  { value: "yes", label: "Required for the response" },
  { value: "no", label: "Not required" },
];

/**
 * D-384: "What is this file?" for one file, from the pencil on its row. One answer sets whether it is part of the RFP or
 * background, its type, and whether its requirements are added to the list; Type, Version and Required stay under More
 * details for the rare case. Running the inventory again keeps what a person set here.
 */
export function FileCorrection({
  rfpId,
  file,
  save,
  hasRequirements = false,
  actorId,
  replaces,
}: {
  rfpId: string;
  /** The person saving, for "Records as". */
  actorId: string;
  file: FileValues;
  save: (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string }>;
  /** Requirements are already read, so a change waits for Read the RFP again. */
  hasRequirements?: boolean;
  /** D-524: the earlier file this one replaces, saved as its own act (package_file_replaces, with its Undo). */
  replaces?: { value: string | null; candidates: ReplaceCandidate[]; save: (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string }> };
}) {
  const [open, setOpen] = useState(false);
  const kindNow = backgroundKind(file);
  // Item 4 S1: a file nobody answered shows Signet's answer, with "Let Signet decide" ticked in the menu.
  const signetsAnswer = answerOf(file);
  const answerNow: FileChoice = file.by_signet ? SIGNET : signetsAnswer;
  const [answer, setAnswer] = useState<FileChoice>(answerNow);
  const [type, setType] = useState(file.document_type);
  const [version, setVersion] = useState(kindNow ? "unknown" : file.version_status);
  const [round, setRound] = useState(file.round ? String(file.round) : "");
  const [required, setRequired] = useState(file.required_for_response ? "yes" : "no");
  const replacesNow = replaces?.value ?? NO_EARLIER;
  const [earlier, setEarlier] = useState(replacesNow);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const toSignet = answer === SIGNET && !file.by_signet;
  const background = answer !== SIGNET && isKind(answer);
  // The model's type is free text; one outside the list still shows as the current choice.
  const types = (RFP_FILE_TYPES as readonly string[]).includes(type) ? RFP_FILE_TYPES : [type, ...RFP_FILE_TYPES];
  const yearBad = answer === "earlier_round" && !validRound(Number(round));
  const lists = answer === SIGNET ? file.reads_requirements : listsRequirements(answer);
  const waits = hasRequirements && lists && !file.reads_requirements;

  function reset() {
    setAnswer(answerNow);
    setType(kindNow ? "unknown" : file.document_type);
    setVersion(kindNow ? "unknown" : file.version_status);
    setRound(file.round ? String(file.round) : "");
    setRequired(file.required_for_response ? "yes" : "no");
    setEarlier(replacesNow);
    setError(null);
  }

  function choose(next: FileChoice) {
    setAnswer(next);
    // Signet's choice puts the fields back as they are; saving hands them to Signet (the inventory's values).
    if (next === SIGNET) {
      setType(kindNow ? "unknown" : file.document_type);
      setVersion(kindNow ? "unknown" : file.version_status);
      setRequired(file.required_for_response ? "yes" : "no");
      return;
    }
    // A background file never replaces a file of the RFP (`mayReplace`): the choice goes when it no longer fits.
    if (replaces && earlier !== NO_EARLIER && !replaceable(replaces.candidates, isKind(next)).some((c) => c.id === earlier)) setEarlier(NO_EARLIER);
    const f = answerFields(next);
    if (f.type) setType(f.type);
    // Leaving addendum or terms for another answer that is part of the RFP: a plain type the inventory would give.
    else if (!f.kind && (type === "addendum" || type === "terms" || isKind(type) || kindNow)) setType(next === "rfp" ? "solicitation" : "attachment");
    if (next === "addendum") setVersion("addendum");
    else if (version === "addendum") setVersion(kindNow ? "unknown" : file.version_status === "addendum" ? "current" : file.version_status);
  }

  return (
    <>
      <Tip text="What is this file?"><Button
        type="button"
        size="icon-xs"
        variant="ghost"
        className="text-muted-foreground"
        aria-label={`What is ${file.name}?`}
        onClick={() => {
          reset();
          setOpen(true);
        }}
      >
        <Pencil aria-hidden />
      </Button></Tip>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <form
            className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (pending) return;
              if (yearBad) return setError("An earlier round needs its year, like 2023.");
              const f = answerFields(answer);
              const fd = new FormData();
              fd.set("package_item_id", file.package_item_id);
              if (toSignet) fd.set("to_signet", "yes");
              fd.set("document_type", f.kind || type);
              fd.set("version_status", background ? "reference" : version);
              fd.set("required_for_response", background ? "no" : required);
              if (answer === "earlier_round") fd.set("round", round);
              // The app's own choice stays the app's until a person changes it.
              if (!background && (file.requirements_source !== null || lists !== file.reads_requirements)) fd.set("requirements_source", lists ? "read" : "not_read");
              // Two acts, each with its own Undo: the answer only when it changed, then Replaces only when it changed.
              const corrected = toSignet || (answer !== SIGNET && answer !== answerNow) || type !== (kindNow ? "unknown" : file.document_type) || version !== (kindNow ? "unknown" : file.version_status) || round !== (file.round ? String(file.round) : "") || required !== (file.required_for_response ? "yes" : "no");
              const relinked = !!replaces && earlier !== replacesNow;
              if (!corrected && !relinked) return setOpen(false);
              setError(null);
              start(async () => {
                const said: string[] = [];
                if (corrected) {
                  const r = await save(rfpId, fd);
                  if (!r.ok) return setError(r.message);
                  said.push(r.message);
                }
                if (relinked && replaces) {
                  const rf = new FormData();
                  rf.set("package_item_id", file.package_item_id);
                  rf.set(REPLACES_FIELD, earlier === NO_EARLIER ? "" : earlier);
                  const r = await replaces.save(rfpId, rf);
                  if (!r.ok) {
                    if (said.length) router.refresh();
                    return setError(r.message);
                  }
                  said.push(r.message);
                }
                toast(said.join(" "));
                setOpen(false);
                router.refresh();
              });
            }}
          >
            <DialogHeader>
              <DialogTitle className="pr-8 text-pretty break-words">{file.name}</DialogTitle>
            </DialogHeader>
            <FormField
              label="What is this file?"
              hint={
                waits
                  ? `${answer === "terms" ? "The contract is" : "The RFP is"} added to the requirements the next time you press Read the RFP again.`
                  : answer === SIGNET
                    ? file.by_signet
                      ? "Set by Signet after reading. Change it here."
                      : "Signet sets it from what it reads in the file, and reads it again when the files are inventoried."
                    : undefined
              }
            >
              <FileAnswerSelect id={`what-${file.package_item_id}`} value={answer} onChange={choose} signet="set" guess={file.by_signet ? signetsAnswer : null} />
            </FormField>
            {answer === "earlier_round" && (
              <FormField label="Year">
                <Input type="number" inputMode="numeric" min={ROUND_MIN} max={ROUND_MAX} value={round} onChange={(e) => setRound(e.target.value)} className="w-28" aria-invalid={yearBad || undefined} />
              </FormField>
            )}
            {/* D-524: in view, since it stops the earlier file being read. Shown when there is a file it could replace. */}
            {replaces && (earlier !== NO_EARLIER || replaceable(replaces.candidates, background, file.package_item_id).length > 0) && (
              <FormField label="Replaces" hint={earlier !== NO_EARLIER ? "Signet stops reading and filling the earlier file. It stays listed." : undefined}>
                <ReplacesSelect id={`replaces-${file.package_item_id}`} value={earlier} onChange={setEarlier} candidates={replaces.candidates} background={background} self={file.package_item_id} />
              </FormField>
            )}
            {!background && (
              <details className="group/more">
                <summary className="w-fit cursor-pointer rounded-xs text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring">More details</summary>
                <div className="mt-3 grid gap-4">
                  <FormField label="Type">
                    <ChoiceSelect value={type} onValueChange={setType} options={types.map((t) => ({ value: t, label: label(t) }))} />
                  </FormField>
                  <FormField label="Version">
                    <ChoiceSelect value={version} onValueChange={setVersion} options={VERSION_OPTIONS} />
                  </FormField>
                  <FormField label="Required">
                    <ChoiceSelect value={required} onValueChange={setRequired} options={REQUIRED_OPTIONS} />
                  </FormField>
                </div>
              </details>
            )}
            {kindNow === KEEP_UNREAD && answer !== KEEP_UNREAD && (
              <p className="text-meta text-muted-foreground">Signet reads it when you save, and it cannot be kept without reading again.</p>
            )}
            {error && <FormError>{error}</FormError>}
            <DialogFooter className="sm:flex-wrap sm:items-center">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" pending={pending} className="max-sm:order-last">
                Save
              </Button>
              {/* Directly under the button: on a phone's reversed column the button goes last (top) and this sits under it. */}
              <RecordsAs actorName={actorName(actorId)} className="basis-full text-meta sm:order-last sm:text-right" />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
