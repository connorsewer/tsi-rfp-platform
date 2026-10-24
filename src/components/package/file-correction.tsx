"use client";

import { Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { VERSION_STATUS } from "@/lib/domain/enums";
import { BACKGROUND_KINDS, KEEP_UNREAD, KIND_WORDS, RFP_FILE_TYPES, ROUND_MAX, ROUND_MIN, backgroundKind, validRound } from "@/lib/ingest/file-roles";
import { Input } from "@/components/ui/input";
import { FormError } from "@/components/tsi/form-error";
import { Tip } from "@/components/tsi/tip";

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
}

const ROLE_OPTIONS = [
  { value: "rfp", label: "Part of this RFP" },
  { value: "background", label: "Background" },
];
// D-283: Kept without reading is chosen only as a file is added, before any text is taken out; a file read already can't become it here.
const KIND_OPTIONS = BACKGROUND_KINDS.map((k) => ({ value: k, label: KIND_WORDS[k] }));
const kindOptions = (now: string | null) => KIND_OPTIONS.filter((o) => o.value !== KEEP_UNREAD || now === KEEP_UNREAD);
// Background is a role, not a version: the Role field sets it.
const VERSION_OPTIONS = VERSION_STATUS.filter((v) => v !== "reference").map((v) => ({ value: v, label: label(v) }));
const READ_OPTIONS = [
  { value: "read", label: "List requirements" },
  { value: "not_read", label: "Don't list requirements" },
];
const REQUIRED_OPTIONS = [
  { value: "yes", label: "Required for the response" },
  { value: "no", label: "Not required" },
];

/**
 * The inventory's type, version and Required, and whether requirements are read from it, for one file, corrected in a small
 * dialog from the file's row. Running the inventory again keeps what a person set here.
 */
export function FileCorrection({
  rfpId,
  file,
  save,
  hasRequirements = false,
}: {
  rfpId: string;
  file: FileValues;
  save: (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string }>;
  /** Requirements are already read, so a change waits for Read the RFP again. */
  hasRequirements?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const kindNow = backgroundKind(file);
  const [role, setRole] = useState(kindNow ? "background" : "rfp");
  const [type, setType] = useState(kindNow ?? file.document_type);
  const [version, setVersion] = useState(kindNow ? "unknown" : file.version_status);
  const [round, setRound] = useState(file.round ? String(file.round) : "");
  const [required, setRequired] = useState(file.required_for_response ? "yes" : "no");
  const readNow = file.reads_requirements ? "read" : "not_read";
  const [reads, setReads] = useState(readNow);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  // The model's type is free text; one outside the list still shows as the current choice.
  const types = (RFP_FILE_TYPES as readonly string[]).includes(file.document_type) || kindNow ? RFP_FILE_TYPES : [file.document_type, ...RFP_FILE_TYPES];
  const background = role === "background";
  const yearBad = background && type === "earlier_round" && !validRound(Number(round));
  const wasBackground = kindNow !== null;

  function chooseRole(next: string) {
    setRole(next);
    // The two roles have their own type lists; moving between them starts from the first honest choice.
    if (next === "background") setType(kindNow ?? "background");
    else {
      setType("unknown");
      setVersion("unknown");
    }
  }

  return (
    <>
      <Tip text={"Correct role, type, version, Required or Requirements"}><Button
        type="button"
        size="icon-xs"
        variant="ghost"
        className="text-muted-foreground"
        aria-label={`Correct role, type, version, Required or Requirements for ${file.name}`}
        onClick={() => {
          setRole(kindNow ? "background" : "rfp");
          setType(kindNow ?? file.document_type);
          setVersion(kindNow ? "unknown" : file.version_status);
          setRound(file.round ? String(file.round) : "");
          setRequired(file.required_for_response ? "yes" : "no");
          setReads(readNow);
          setError(null);
          setOpen(true);
        }}
      >
        <Pencil aria-hidden />
      </Button></Tip>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (pending) return;
              if (yearBad) return setError("An earlier round needs its year, like 2023.");
              const fd = new FormData();
              fd.set("package_item_id", file.package_item_id);
              fd.set("document_type", type);
              fd.set("version_status", background ? "reference" : version);
              fd.set("required_for_response", background ? "no" : required);
              if (background && type === "earlier_round") fd.set("round", round);
              // The app's own choice stays the app's until a person changes it.
              if (!background && (file.requirements_source !== null || reads !== readNow)) fd.set("requirements_source", reads);
              setError(null);
              start(async () => {
                const r = await save(rfpId, fd);
                if (!r.ok) return setError(r.message);
                toast(r.message);
                setOpen(false);
                router.refresh();
              });
            }}
          >
            <DialogHeader>
              <DialogTitle className="truncate">{file.name}</DialogTitle>
              <DialogDescription>The inventory set these. Recorded under your name, and running the inventory again keeps what you set.</DialogDescription>
            </DialogHeader>
            <FormField label="Role" hint={!background && wasBackground ? "It is typed and read the next time you press Read the RFP again." : undefined}>
              <ChoiceSelect value={role} onValueChange={chooseRole} options={ROLE_OPTIONS} />
            </FormField>
            {background ? (
              <>
                <FormField label="Type">
                  <ChoiceSelect value={type} onValueChange={setType} options={kindOptions(kindNow)} />
                </FormField>
                {type === "earlier_round" && (
                  <FormField label="Year">
                    <Input type="number" inputMode="numeric" min={ROUND_MIN} max={ROUND_MAX} value={round} onChange={(e) => setRound(e.target.value)} className="w-28" aria-invalid={yearBad || undefined} />
                  </FormField>
                )}
                <p className="text-meta text-muted-foreground">No requirements or fields are listed from a background file. Ask can read and cite it, unless it&rsquo;s kept without reading.</p>
              </>
            ) : (
              <>
                <FormField label="Type">
                  <ChoiceSelect value={type} onValueChange={setType} options={types.map((t) => ({ value: t, label: label(t) }))} />
                </FormField>
                <FormField label="Version">
                  <ChoiceSelect value={version} onValueChange={setVersion} options={VERSION_OPTIONS} />
                </FormField>
                <FormField label="Required">
                  <ChoiceSelect value={required} onValueChange={setRequired} options={REQUIRED_OPTIONS} />
                </FormField>
                <FormField label="Requirements" hint={hasRequirements && reads !== readNow ? "Takes effect the next time you press Read the RFP again." : undefined}>
                  <ChoiceSelect value={reads} onValueChange={setReads} options={READ_OPTIONS} />
                </FormField>
              </>
            )}
            {kindNow === KEEP_UNREAD && (!background || type !== KEEP_UNREAD) && (
              <p className="text-meta text-muted-foreground">Signet reads it when you save, and it can&rsquo;t be kept without reading again.</p>
            )}
            {error && (
              <FormError>
                {error}
              </FormError>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" pending={pending}>
                Save file details
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
