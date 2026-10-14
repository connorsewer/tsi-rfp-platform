"use client";

import { ChevronDown, Pencil, Plus } from "lucide-react";
import { Avatar } from "@/components/tsi/avatar";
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
import { FormError } from "@/components/tsi/form-error";

type Act = (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string }>;

const KIND_OPTIONS = [
  { value: "question", label: "Question to answer" },
  { value: "instruction", label: "Instruction" },
  { value: "boilerplate", label: "Boilerplate" },
  { value: "heading", label: "Heading" },
];
const LEVEL_OPTIONS = MANDATORY_LEVEL.map((v) => ({ value: v, label: label(v) }));
/** D-174: the outline levels, as Word names them. */
const HEADING_OPTIONS = ["1", "2", "3", "4"].map((v) => ({ value: v, label: `Heading ${v}` }));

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
  /** "1" to "4" for a heading; ignored for any other kind. */
  heading_level: string;
}

const BLANK: RequirementDraft = { text: "", label: "", mandatory_level: "mandatory", kind: "question", heading_level: "1" };
/** D-174: what "Add below" starts from, since a missing heading is the usual reason. */
const BLANK_HEADING: RequirementDraft = { ...BLANK, kind: "heading" };

/**
 * Add the question extraction missed, or correct one it got wrong, in a small dialog.
 * With `requirementId` it edits that row; with `below`, it adds one just under that row
 * (D-174: a heading the extraction missed); with neither, it adds one at the end.
 */
export function RequirementDialog({ rfpId, save, requirementId, values, below }: { rfpId: string; save: Act; requirementId?: string; values?: RequirementDraft; below?: { id: string; name: string } }) {
  const editing = !!requirementId;
  const start = values ?? (below ? BLANK_HEADING : BLANK);
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<RequirementDraft>(start);
  const { pending, error, setError, run } = useAct(rfpId);
  const set = (k: keyof RequirementDraft) => (x: string) => setV((s) => ({ ...s, [k]: x }));
  const heading = v.kind === "heading";
  const noun = heading ? "heading" : "question";

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant={editing || below ? "ghost" : "outline"}
        onClick={() => {
          setV(start);
          setError(null);
          setOpen(true);
        }}
      >
        {editing ? <Pencil aria-hidden /> : <Plus aria-hidden />}
        {editing ? "Edit" : below ? "Add below" : "Add question"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (pending) return;
              run(save, { ...v, ...(requirementId ? { requirement_id: requirementId } : {}), ...(below ? { after: below.id } : {}) }, () => setOpen(false));
            }}
          >
            <DialogHeader>
              <DialogTitle>{editing ? `Correct this ${noun}` : below ? `Add below ${below.name}` : `Add a ${noun}`}</DialogTitle>
              <DialogDescription>
                {editing
                  ? "Recorded under your name. Running extraction again won't undo it."
                  : below
                    ? "It goes just under that row, and no other row's number changes. Recorded under your name."
                    : "For one the extraction missed. Give it a number and it goes where that number falls. Recorded under your name."}
              </DialogDescription>
            </DialogHeader>
            <FormField label={heading ? "The heading, as the RFP words it" : "What the RFP asks"}>
              <Textarea value={v.text} onChange={(e) => set("text")(e.target.value)} rows={heading ? 2 : 4} className="font-reading text-reading" />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-[7rem_minmax(0,1fr)_minmax(0,1fr)]">
              <FormField label="Number" optional hint="Like 3.2.1.">
                <Input value={v.label} onChange={(e) => set("label")(e.target.value)} autoComplete="off" className="font-mono" />
              </FormField>
              {heading ? (
                <FormField label="Level" hint="Heading 1 is the top.">
                  <ChoiceSelect value={v.heading_level} onValueChange={set("heading_level")} options={HEADING_OPTIONS} />
                </FormField>
              ) : (
                <FormField label="How required">
                  <ChoiceSelect value={v.mandatory_level} onValueChange={set("mandatory_level")} options={LEVEL_OPTIONS} />
                </FormField>
              )}
              <FormField label="Kind">
                <ChoiceSelect value={v.kind} onValueChange={set("kind")} options={KIND_OPTIONS} />
              </FormField>
            </div>
            {error && (
              <FormError>
                {error}
              </FormError>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton missing={v.text.trim() ? null : heading ? "Write the heading." : "Write what the RFP asks."} pending={pending} keys={null} primary={false} hintClassName="self-center sm:order-first sm:mr-auto">
                {editing ? `Save ${noun}` : `Add ${noun}`}
              </SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Take a question off the list. The confirmation says what happens; the server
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
            <FormError>
              {error}
            </FormError>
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

/**
 * D-174. One question the extraction split in two: the row below joins this one. The
 * confirmation shows the words that move; the server refuses, in a sentence, when something
 * hangs off the row below.
 */
export function JoinWithNext({ rfpId, requirementId, name, next, join }: { rfpId: string; requirementId: string; name: string; next: { id: string; name: string; text: string }; join: Act }) {
  const [open, setOpen] = useState(false);
  const { pending, error, setError, run } = useAct(rfpId);
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        Join {next.name}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Join {next.name} into {name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              For one question read as two. These words go on the end of {name}, and {next.name} leaves the list. The record keeps both.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <blockquote className="max-w-measure border-l-2 border-border pl-3 text-table text-pretty text-muted-foreground">{next.text}</blockquote>
          {error && (
            <FormError>
              {error}
            </FormError>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Keep them apart</AlertDialogCancel>
            <Button pending={pending} onClick={() => run(join, { requirement_id: requirementId, next_id: next.id }, () => setOpen(false))}>
              Join
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** A form or attachment the instructions name that extraction missed, added by name. */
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
        <FormError inline className="text-meta">
          {error}
        </FormError>
      )}
    </form>
  );
}

/** "Mark as" choices: the kinds, with a heading at each of its levels (D-174). */
const MARK_OPTIONS = [...KIND_OPTIONS.filter((o) => o.value !== "heading").map((o) => ({ ...o, level: "" })), ...HEADING_OPTIONS.map((o) => ({ value: "heading", label: o.label, level: o.value }))];

/**
 * The picked rows' kind, in one go: "Mark as" Question to answer, Instruction, Boilerplate or
 * Heading 1 to 4. A refusal or a partial change comes back as a toast in a sentence.
 */
export function MarkPickedAs({ rfpId, ids, change, onDone }: { rfpId: string; ids: string[]; change: Act; onDone: () => void }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  // Rule 9: the trigger never greys out; a press while one runs does nothing.
  const mark = (kind: string, level: string) => {
    if (pending) return;
    const fd = new FormData();
    fd.set("requirement_ids", ids.join(","));
    fd.set("kind", kind);
    fd.set("heading_level", level);
    start(async () => {
      const r = await change(rfpId, fd);
      toast(r.message);
      if (r.ok) onDone();
      router.refresh();
    });
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-busy={pending || undefined} className={buttonVariants({ size: "sm" })}>
        Mark as
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-48">
        {MARK_OPTIONS.map((o) => (
          <DropdownMenuItem key={o.label} onClick={() => mark(o.value, o.level)}>
            {o.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * D-205: the picked questions and instructions to one person, from the selection bar. Picked
 * headings and boilerplate take no owner, so the count names only the rows that do.
 */
export function AssignPickedTo({ rfpId, ids, people, assign, onDone }: { rfpId: string; ids: string[]; people: Array<{ id: string; name: string }>; assign: Act; onDone: () => void }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const give = (owner_id: string) => {
    if (pending) return;
    const fd = new FormData();
    fd.set("requirement_ids", ids.join(","));
    fd.set("owner_id", owner_id);
    start(async () => {
      const r = await assign(rfpId, fd);
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      onDone();
      router.refresh();
    });
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-busy={pending || undefined} className={buttonVariants({ size: "sm", variant: "outline" })}>
        Assign {ids.length} to
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 w-auto min-w-48 overflow-y-auto">
        {people.map((p) => (
          <DropdownMenuItem key={p.id} onClick={() => give(p.id)}>
            <Avatar name={p.name} id={p.id} size="xs" decorative />
            {p.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
