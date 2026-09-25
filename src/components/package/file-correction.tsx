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
import { Spinner } from "@/components/ui/spinner";
import { VERSION_STATUS } from "@/lib/domain/enums";
import { DOCUMENT_TYPES } from "@/lib/ingest/document-types";

export interface FileValues {
  package_item_id: string;
  name: string;
  document_type: string;
  version_status: string;
  required_for_response: boolean;
}

const VERSION_OPTIONS = VERSION_STATUS.map((v) => ({ value: v, label: label(v) }));
const REQUIRED_OPTIONS = [
  { value: "yes", label: "Required for the response" },
  { value: "no", label: "Not required" },
];

/**
 * AE-2. The inventory's type, version and Required for one file, corrected in a small
 * dialog from the file's row. Running the inventory again keeps what a person set here.
 */
export function FileCorrection({ rfpId, file, save }: { rfpId: string; file: FileValues; save: (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string }> }) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState(file.document_type);
  const [version, setVersion] = useState(file.version_status);
  const [required, setRequired] = useState(file.required_for_response ? "yes" : "no");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  // The model's type is free text; one outside the list still shows as the current choice.
  const types = (DOCUMENT_TYPES as readonly string[]).includes(file.document_type) ? DOCUMENT_TYPES : [file.document_type, ...DOCUMENT_TYPES];

  return (
    <>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        className="text-muted-foreground"
        aria-label={`Correct type, version or Required for ${file.name}`}
        title="Correct type, version or Required"
        onClick={() => {
          setType(file.document_type);
          setVersion(file.version_status);
          setRequired(file.required_for_response ? "yes" : "no");
          setError(null);
          setOpen(true);
        }}
      >
        <Pencil aria-hidden />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData();
              fd.set("package_item_id", file.package_item_id);
              fd.set("document_type", type);
              fd.set("version_status", version);
              fd.set("required_for_response", required);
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
            <FormField label="Type">
              <ChoiceSelect value={type} onValueChange={setType} options={types.map((t) => ({ value: t, label: label(t) }))} />
            </FormField>
            <FormField label="Version">
              <ChoiceSelect value={version} onValueChange={setVersion} options={VERSION_OPTIONS} />
            </FormField>
            <FormField label="Required">
              <ChoiceSelect value={required} onValueChange={setRequired} options={REQUIRED_OPTIONS} />
            </FormField>
            {error && (
              <p role="alert" className="text-table text-gov-contradicts">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                {pending && <Spinner />}
                Save file details
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
