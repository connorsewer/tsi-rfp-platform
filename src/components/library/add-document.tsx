"use client";

import { FilePlus2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SubmitButton } from "@/components/tsi/submit-button";
import { SHELF_LABELS } from "@/lib/library/shelves";
import { UPLOAD_MAX_BYTES, UPLOAD_MAX_MB, UPLOAD_TYPES } from "@/lib/library/upload-types";
import { DOC_TYPES, DOC_TYPE_LABELS, SHELF_FOR_TYPE, classifyDocument, type DocType } from "@/lib/retrieve/import/document-classify";
import { cn } from "@/lib/utils";
import { FormError } from "@/components/tsi/form-error";
import { DatePicker } from "@/components/tsi/date-picker";

type Add = (fd: FormData) => Promise<{ ok: boolean; message: string; id?: string }>;

/** Picker order: the kinds Nikki's team adds most, then the rest; "sme_list" is imported from Settings, not here. */
const TYPE_OPTIONS = DOC_TYPES.filter((t) => t !== "sme_list").map((t) => ({ value: t, label: DOC_TYPE_LABELS[t] }));

interface Picked {
  file: File;
  title: string;
  doc_type: DocType;
  entity: "TSI" | "TSI Canada";
  valid_through: string;
  person: string;
  /** What the name said, so a changed field can show where it came from. */
  read: { doc_type: DocType; valid_through: string | null };
}

const mb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/**
 * D-097. Add a document to the library: pick a file, check what its name says it is, add it.
 * The dialog reads the name the same way the folder import does (document-classify.ts), so the
 * fields arrive filled and a person only corrects what's wrong. With `replaces`, the new copy
 * retires the one open on the page. With `person`, it adds a resume or bio for that person.
 */
export function AddDocument({
  add,
  replaces,
  person,
  trigger = "button",
  onAdded,
  open: openProp,
  onOpenChange,
}: {
  add: Add;
  replaces?: { id: string; title: string; doc_type: DocType; entity: "TSI" | "TSI Canada" };
  person?: string;
  /** "none": no button of its own; a menu opens it through `open` and `onOpenChange`. */
  trigger?: "button" | "quiet" | "none";
  onAdded?: (id: string) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const router = useRouter();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpen = (next: boolean) => (onOpenChange ? onOpenChange(next) : setOwnOpen(next));
  const [picked, setPicked] = useState<Picked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const ids = { file: useId(), hint: useId() };

  const pick = (file: File | undefined) => {
    setError(null);
    if (!file) return;
    const ext = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".")).toLowerCase() : "";
    if (!(UPLOAD_TYPES as readonly string[]).includes(ext)) return setError(`${ext || "That file"} cannot go in the library. Add a PDF, Word, Excel, PowerPoint, image or text file.`);
    if (file.size > UPLOAD_MAX_BYTES) return setError(`That file is ${mb(file.size)}. The library takes files up to ${UPLOAD_MAX_MB} MB.`);
    const read = classifyDocument(file.name);
    const doc_type: DocType = person ? (read.doc_type === "bio" ? "bio" : "resume") : replaces ? replaces.doc_type : read.doc_type === "sme_list" ? "document" : read.doc_type;
    setPicked({
      file,
      title: read.title,
      doc_type,
      entity: replaces?.entity ?? read.entity,
      valid_through: read.valid_through ?? "",
      person: person ?? read.person ?? "",
      read: { doc_type: read.doc_type, valid_through: read.valid_through },
    });
  };

  const reset = () => {
    setPicked(null);
    setError(null);
    if (input.current) input.current.value = "";
  };

  const submit = () => {
    if (!picked || pending || missing) return;
    const fd = new FormData();
    fd.set("file", picked.file);
    fd.set("title", picked.title);
    fd.set("doc_type", picked.doc_type);
    fd.set("entity", picked.entity);
    fd.set("valid_through", picked.valid_through);
    if (picked.doc_type === "resume" || picked.doc_type === "bio") fd.set("person", picked.person);
    if (replaces) fd.set("replaces", replaces.id);
    start(async () => {
      const r = await add(fd);
      if (!r.ok || !r.id) return setError(r.message);
      toast(r.message);
      setOpen(false);
      reset();
      if (onAdded) onAdded(r.id);
      else router.push(`/content/${r.id}`);
      router.refresh();
    });
  };

  const personal = picked && (picked.doc_type === "resume" || picked.doc_type === "bio");
  // D-100: the submit stays live; pressed early, this line says what's still needed.
  const missing = !picked ? "Choose a file first." : !picked.title.trim() ? "Give it a name." : personal && !picked.person.trim() ? "Say whose it is." : null;
  const set = <K extends keyof Picked>(k: K, v: Picked[K]) => setPicked((p) => (p ? { ...p, [k]: v } : p));
  const title = replaces ? "Replace with a newer copy" : person ? `Add a resume or bio for ${person}` : "Add a document";

  return (
    <>
      {trigger === "button" ? (
        <Button type="button" variant="outline" onClick={() => setOpen(true)}>
          <FilePlus2 aria-hidden className="size-3.5" />
          <span className="@max-3xl:sr-only">{replaces ? "Replace file" : "Add document"}</span>
        </Button>
      ) : trigger === "none" ? null : (
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>
          <FilePlus2 aria-hidden />
          {replaces ? "Replace file" : person ? "Add a file" : "Add document"}
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (pending) return;
          setOpen(next);
          if (!next) reset();
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <form
            className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              // Rendered inside another form (People's person dialog); a portal still bubbles through React.
              e.stopPropagation();
              submit();
            }}
          >
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription className="text-table text-pretty">
                {replaces
                  ? `“${replaces.title}” will be marked replaced by the new copy, so drafts and submission checks use the new one.`
                  : "It is added to the library as not reviewed, and its text can be searched. Signet fills in the details from the file name. Correct anything that is wrong."}
              </DialogDescription>
            </DialogHeader>

            {!picked ? (
              <label
                htmlFor={ids.file}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  pick(e.dataTransfer.files?.[0]);
                }}
                className={cn(
                  "flex cursor-pointer flex-col items-center gap-1.5 rounded-md border border-dashed border-border-strong px-4 py-8 text-center text-table text-muted-foreground transition-colors hover:bg-surface-subtle has-focus-visible:focus-ring",
                  dragging && "border-link bg-surface-subtle",
                )}
              >
                <Upload aria-hidden className="size-4 text-tertiary" />
                <span>
                  <span className="text-foreground underline underline-offset-2">Choose a file</span> or drop it here
                </span>
                <span id={ids.hint} className="text-meta text-tertiary">
                  PDF, Word, Excel, PowerPoint, images or text, up to {UPLOAD_MAX_MB} MB
                </span>
                <input
                  ref={input}
                  id={ids.file}
                  type="file"
                  accept={UPLOAD_TYPES.join(",")}
                  aria-describedby={ids.hint}
                  className="sr-only"
                  onChange={(e) => pick(e.currentTarget.files?.[0])}
                />
              </label>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3 rounded-sm bg-surface-subtle px-3 py-2 text-table">
                  <span className="min-w-0 truncate" title={picked.file.name}>
                    {picked.file.name} <span className="text-tertiary tabular-nums">· {mb(picked.file.size)}</span>
                  </span>
                  <Button type="button" size="sm" variant="ghost" onClick={reset} disabled={pending}>
                    Choose another
                  </Button>
                </div>
                <FormField label="Name">
                  <Input value={picked.title} onChange={(e) => set("title", e.target.value)} autoComplete="off" />
                </FormField>
                <div className="grid gap-4 sm:grid-cols-2">
                  {!person && (
                    <FormField label="What it is" hint={`Shelf: ${SHELF_LABELS[SHELF_FOR_TYPE[picked.doc_type]]}`}>
                      <ChoiceSelect value={picked.doc_type} onValueChange={(v) => set("doc_type", v as DocType)} options={TYPE_OPTIONS} />
                    </FormField>
                  )}
                  {person && (
                    <FormField label="What it is">
                      <ChoiceSelect value={picked.doc_type} onValueChange={(v) => set("doc_type", v as DocType)} options={TYPE_OPTIONS.filter((o) => o.value === "resume" || o.value === "bio")} />
                    </FormField>
                  )}
                  {!person && (
                    <FormField label="Entity">
                      <ChoiceSelect value={picked.entity} onValueChange={(v) => set("entity", v === "TSI Canada" ? "TSI Canada" : "TSI")} options={[{ value: "TSI", label: "TSI" }, { value: "TSI Canada", label: "TSI Canada" }]} />
                    </FormField>
                  )}
                  {personal && !person && (
                    <FormField label="Person">
                      <Input value={picked.person} onChange={(e) => set("person", e.target.value)} autoComplete="off" placeholder="First and last name" />
                    </FormField>
                  )}
                  {!personal && (
                    <FormField label="Valid through" hint={picked.read.valid_through && picked.valid_through === picked.read.valid_through ? "From the file name" : "Optional. After this date it reads as out of date."}>
                      <DatePicker value={picked.valid_through} onChange={(day) => set("valid_through", day)} className="w-full" />
                    </FormField>
                  )}
                </div>
              </>
            )}

            {error && (
              <FormError>
                {error}
              </FormError>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <SubmitButton missing={missing} pending={pending} primary={false} hintBefore>
                {replaces ? "Replace" : "Add to library"}
              </SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
