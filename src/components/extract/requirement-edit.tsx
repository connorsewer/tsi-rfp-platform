"use client";

import { ChevronDown, Pencil, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { MANDATORY_LEVEL } from "@/lib/domain/enums";

type Act = (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string }>;

const KIND_OPTIONS = [
  { value: "question", label: "Question to answer" },
  { value: "instruction", label: "Instruction" },
  { value: "boilerplate", label: "Boilerplate" },
];
const LEVEL_OPTIONS = MANDATORY_LEVEL.map((v) => ({ value: v, label: label(v) }));

/** Runs one act: toast on success, the refusal inline, a refresh so the table reads the record. */
function useAct(rfpId: string) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const run = (act: Act, fields: Record<string, string>, done: () => void) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    setError(null);
    start(async () => {
      const r = await act(rfpId, fd);
      if (!r.ok) return setError(r.message);
      toast(r.message);
      done();
      router.refresh();
    });
  };
  return { pending, error, setError, run };
}

export interface RequirementDraft {
  text: string;
  label: string;
  mandatory_level: string;
  kind: string;
}

const BLANK: RequirementDraft = { text: "", label: "", mandatory_level: "mandatory", kind: "question" };

/**
 * AE-2. Add the question extraction missed, or correct one it got wrong, in a small dialog.
 * With `requirementId` it edits that row; without, it adds one.
 */
export function RequirementDialog({ rfpId, save, requirementId, values }: { rfpId: string; save: Act; requirementId?: string; values?: RequirementDraft }) {
  const editing = !!requirementId;
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<RequirementDraft>(values ?? BLANK);
  const { pending, error, setError, run } = useAct(rfpId);
  const set = (k: keyof RequirementDraft) => (x: string) => setV((s) => ({ ...s, [k]: x }));

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant={editing ? "ghost" : "outline"}
        onClick={() => {
          setV(values ?? BLANK);
          setError(null);
          setOpen(true);
        }}
      >
        {editing ? <Pencil aria-hidden /> : <Plus aria-hidden />}
        {editing ? "Edit" : "Add question"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (pending) return;
              run(save, { ...v, ...(requirementId ? { requirement_id: requirementId } : {}) }, () => setOpen(false));
            }}
          >
            <DialogHeader>
              <DialogTitle>{editing ? "Correct this question" : "Add a question"}</DialogTitle>
              <DialogDescription>
                {editing ? "Recorded under your name. Running extraction again won't undo it." : "For one the extraction missed. Recorded under your name."}
              </DialogDescription>
            </DialogHeader>
            <FormField label="What the RFP asks">
              <Textarea value={v.text} onChange={(e) => set("text")(e.target.value)} rows={4} className="text-reading" />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-[7rem_minmax(0,1fr)_minmax(0,1fr)]">
              <FormField label="Number" optional hint="Like 3.2.1.">
                <Input value={v.label} onChange={(e) => set("label")(e.target.value)} autoComplete="off" className="font-mono" />
              </FormField>
              <FormField label="How required">
                <ChoiceSelect value={v.mandatory_level} onValueChange={set("mandatory_level")} options={LEVEL_OPTIONS} />
              </FormField>
              <FormField label="Kind">
                <ChoiceSelect value={v.kind} onValueChange={set("kind")} options={KIND_OPTIONS} />
              </FormField>
            </div>
            {error && (
              <p role="alert" className="text-table text-gov-contradicts">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton missing={v.text.trim() ? null : "Write what the RFP asks."} pending={pending} keys={null} primary={false} hintClassName="self-center sm:order-first sm:mr-auto">
                {editing ? "Save question" : "Add question"}
              </SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * AE-2. Take a question off the list. The confirmation says what happens; the server
 * refuses, in a sentence, when a draft, an expert question or a gate still needs it.
 */
export function RemoveRequirement({ rfpId, requirementId, name, remove, onRemoved }: { rfpId: string; requirementId: string; name: string; remove: Act; onRemoved: () => void }) {
  const [open, setOpen] = useState(false);
  const { pending, error, setError, run } = useAct(rfpId);
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="text-muted-foreground"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        Remove
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {name}?</AlertDialogTitle>
            <AlertDialogDescription>It leaves the question list, drafting and the exports. The record keeps it, and running extraction again won&rsquo;t add it back.</AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <p role="alert" className="text-table text-gov-contradicts">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <Button
              variant="destructive"
              pending={pending}
              onClick={() =>
                run(remove, { requirement_id: requirementId }, () => {
                  setOpen(false);
                  onRemoved();
                })
              }
            >
              Remove question
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** AE-2. A form or attachment the instructions name that extraction missed, added by name. */
export function AddArtifact({ rfpId, add }: { rfpId: string; add: Act }) {
  const [name, setName] = useState("");
  const { pending, error, run } = useAct(rfpId);
  return (
    <form
      className="flex flex-col gap-1.5 border-b border-border px-6 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        run(add, { name }, () => setName(""));
      }}
    >
      <span className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="add-artifact">
          Form or attachment the RFP asks for
        </label>
        <Input id="add-artifact" value={name} onChange={(e) => setName(e.target.value)} placeholder="A form or attachment the RFP asks for" autoComplete="off" className="max-w-sm" />
        <SubmitButton missing={name.trim() ? null : "Name the form or attachment."} pending={pending} keys={null} primary={false} variant="outline" className="h-7 gap-1">
          Add to list
        </SubmitButton>
      </span>
      {error && (
        <span role="alert" className="text-meta text-gov-contradicts">
          {error}
        </span>
      )}
    </form>
  );
}

/**
 * The picked rows' kind, in one go: "Mark as" Question to answer, Instruction or Boilerplate.
 * A refusal or a partial change comes back as a toast in a sentence.
 */
export function MarkPickedAs({ rfpId, ids, change, onDone }: { rfpId: string; ids: string[]; change: Act; onDone: () => void }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const mark = (kind: string) => {
    const fd = new FormData();
    fd.set("requirement_ids", ids.join(","));
    fd.set("kind", kind);
    start(async () => {
      const r = await change(rfpId, fd);
      toast(r.message);
      if (r.ok) onDone();
      router.refresh();
    });
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger disabled={pending} className={buttonVariants({ size: "sm" })}>
        Mark as
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-48">
        {KIND_OPTIONS.map((o) => (
          <DropdownMenuItem key={o.value} onClick={() => mark(o.value)}>
            {o.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Read the RFP's requirements again with the current reader. It replaces only the rows nobody
 * has worked on, so the confirmation says what stays.
 */
export function ReadRequirementsAgain({ rfpId, reread }: { rfpId: string; reread: (rfp_id: string) => Promise<{ ok: boolean; message: string }> }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="text-muted-foreground"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        Read the RFP again
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Read the requirements again?</AlertDialogTitle>
            <AlertDialogDescription>
              The files are read again and the requirements nobody has worked on are replaced, in the RFP&rsquo;s own words. Rows someone added or changed, and any with an owner, a draft, an expert question or a decided gate, stay as they are. Open gates are suggested again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <p role="alert" className="text-table text-gov-contradicts">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              pending={pending}
              onClick={() =>
                start(async () => {
                  const r = await reread(rfpId);
                  if (!r.ok) return setError(r.message);
                  toast(r.message);
                  setOpen(false);
                  router.refresh();
                })
              }
            >
              Read again
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
