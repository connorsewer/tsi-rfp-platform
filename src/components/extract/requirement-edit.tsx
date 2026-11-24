"use client";

import { Check, ChevronDown, ChevronLeft, ChevronRight, Pencil, Plus, X } from "lucide-react";
import { Avatar } from "@/components/tsi/avatar";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { TOP_OF_LIST } from "@/lib/extract/top-of-list";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { MANDATORY_LEVEL, RESPONSE_TYPE } from "@/lib/domain/enums";
import { REQUIREMENT_CATEGORIES } from "@/lib/extract/details";
import { headingWords } from "@/lib/extract/heading-words";
import { FormError } from "@/components/tsi/form-error";
import { useDragSheet } from "@/components/tsi/drag-sheet";
import { usePhone } from "@/components/tsi/use-phone";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useUndo } from "@/components/shell/undo";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import { firstWords } from "./file-lists";
import { MakeOneGate, type OneGateAct, type SeparateAct } from "./one-gate";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

type Act = (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string; gate_id?: string; reopened?: boolean }>;

/** Several requirements' kind set back in one press: one act per kind they had before, since each act sets one kind. */
async function kindsBack(rfpId: string, rows: ReadonlyArray<{ id: string; kind: string; heading_level: number | null }>, change: Act): Promise<{ ok: boolean; message: string }> {
  const groups = new Map<string, { kind: string; level: string; ids: string[] }>();
  for (const r of rows) {
    const level = r.kind === "heading" ? String(r.heading_level ?? 1) : "";
    const g = groups.get(`${r.kind}|${level}`) ?? { kind: r.kind, level, ids: [] };
    g.ids.push(r.id);
    groups.set(`${r.kind}|${level}`, g);
  }
  const failed: string[] = [];
  for (const g of groups.values()) {
    const fd = new FormData();
    fd.set("requirement_ids", g.ids.join(","));
    fd.set("kind", g.kind);
    fd.set("heading_level", g.level);
    const r = await change(rfpId, fd);
    if (!r.ok) failed.push(r.message);
  }
  if (failed.length) return { ok: false, message: failed.join(" ") };
  return { ok: true, message: rows.length === 1 ? "Put back as it was." : `Put ${rows.length} back as they were.` };
}

const KIND_OPTIONS = [
  { value: "question", label: "Question to answer" },
  { value: "instruction", label: "Instruction" },
  { value: "lead_in", label: "Lead-in" },
  { value: "boilerplate", label: "Boilerplate" },
  { value: "heading", label: "Heading" },
];
const KIND_NOUN: Record<string, string> = { question: "question", instruction: "instruction", lead_in: "lead-in", heading: "heading" };
const LEVEL_OPTIONS = MANDATORY_LEVEL.map((v) => ({ value: v, label: label(v) }));
/** D-174: the outline levels, as Word names them. */
const HEADING_OPTIONS = ["1", "2", "3", "4"].map((v) => ({ value: v, label: `Heading ${v}` }));

type Said = { ok: boolean; message: string };
type Undoable = (rfp_id: string, batch: string) => Promise<Said>;

/**
 * Runs one act: a toast on success, with Undo when the act left a batch to take back; the refusal inline, or as a toast
 * where there is no place for it (a menu on the selection bar). A refused act is read again; one that ran sends the page itself.
 */
function useAct(rfpId: string) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const { offer } = useUndo();
  const run = (act: Act, fields: Record<string, string>, done: () => void, tell: (message: string) => string = (m) => m, how: { undo?: Undoable; refused?: "inline" | "toast" } = {}) => {
    // Rule 9: never greyed out; a press while one runs does nothing.
    if (pending) return;
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    setError(null);
    start(async () => {
      const r: Said & { batch?: string } = await act(rfpId, fd);
      if (!r.ok) {
        if (how.refused === "toast") toast(r.message, { duration: 10_000 });
        else setError(r.message);
        return router.refresh();
      }
      const batch = r.batch;
      const undo = how.undo;
      // No router.refresh() after an act that ran: the act sends the page again itself (serverAction), and a second
      // refresh drew the whole page, the RFP's layout and the side menu twice for every press (Joana, PECO, 11-20).
      if (undo && batch) offer({ message: tell(r.message), undo: () => undo(rfpId, batch) });
      else toast(tell(r.message));
      done();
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
  /** D-209: the reader's details, given only when correcting a row. Numbers as typed; blank clears one. */
  details?: RequirementDetailsDraft;
}

export interface RequirementDetailsDraft {
  category: string;
  response_type: string;
  character_limit: string;
  page_limit: string;
  evaluation_weight: string;
  answer_sheet: string;
  answer_cell: string;
}

/** The categories as a picker lists them: A to Z with Other last, the row's own kept when the reader gave one off the list. */
export const categoryOptions = (current?: string) =>
  [...new Set([...(current ? [current] : []), ...REQUIREMENT_CATEGORIES])]
    .map((v) => ({ value: v, label: label(v) }))
    .sort((a, b) => Number(a.value === "other") - Number(b.value === "other") || a.label.localeCompare(b.label));
const RESPONSE_OPTIONS = RESPONSE_TYPE.map((v) => ({ value: v, label: label(v) }));

const BLANK: RequirementDraft = { text: "", label: "", mandatory_level: "mandatory", kind: "question", heading_level: "1" };
/** D-174: what "Add below" starts from, since a missing heading is the usual reason. */
const BLANK_HEADING: RequirementDraft = { ...BLANK, kind: "heading" };

/**
 * Add the question extraction missed, or correct one it got wrong, in a small dialog.
 * With `requirementId` it edits that row; with `below`, it adds one just under that row
 * (D-174: a heading the extraction missed); with neither, it adds one at the end. With rows
 * `picked` in the list, a correction still changes this one row, so it says so and points to Mark as.
 */
/** The passage box opens at its start, so a long passage reads from the top. Module-level, so it runs once per mount. */
function atStart(el: HTMLTextAreaElement | null) {
  el?.setSelectionRange(0, 0);
}

export function RequirementDialog({ rfpId, save, requirementId, values, below, picked = 0 }: { rfpId: string; save: Act; requirementId?: string; values?: RequirementDraft; below?: { id: string; name: string }; picked?: number }) {
  const editing = !!requirementId;
  const start = values ?? (below ? BLANK_HEADING : BLANK);
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<RequirementDraft>(start);
  // D-342: a question added by hand can leave its words out of the response, to hold text under a heading.
  const [withWords, setWithWords] = useState(true);
  const { pending, error, setError, run } = useAct(rfpId);
  const set = (k: Exclude<keyof RequirementDraft, "details">) => (x: string) => setV((s) => ({ ...s, [k]: x }));
  const setDetail = (k: keyof RequirementDetailsDraft) => (x: string) => setV((s) => ({ ...s, details: { ...s.details!, [k]: x } }));
  const heading = v.kind === "heading";
  /** The dialog names the row by its Kind, so an instruction never reads as a question. */
  const noun = KIND_NOUN[v.kind] ?? "row";
  const details = editing && !heading ? v.details : undefined;
  const pickedRows = picked === 1 ? "the selected row" : `the ${picked} selected rows`;
  const others = editing && picked > 0;

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant={editing || below ? "ghost" : "outline"}
        onClick={() => {
          setV(start);
          setWithWords(true);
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
              const { details: d, ...words } = v;
              run(save, { ...words, ...(details && d ? d : {}), ...(requirementId ? { requirement_id: requirementId } : {}), ...(below ? { after: below.id } : {}), ...(!editing && v.kind === "question" && !withWords ? { question_print: "false" } : {}) }, () => setOpen(false), (m) => (others ? `${m} ${picked === 1 ? "The selected row is" : `The ${picked} selected rows are`} unchanged.` : m));
            }}
          >
            <DialogHeader>
              <DialogTitle>{editing ? `Correct this ${noun}` : below ? `Add below ${below.name}` : `Add a ${noun}`}</DialogTitle>
              <DialogDescription>
                {others
                  ? `Save updates only this ${noun}. To change the ${picked === 1 ? "row" : `${picked} rows`} you selected in the list, close this and use Mark as on the bar above the list.`
                  : editing
                  ? "Saved under your name. If Signet reads the RFP again, your change stays."
                  : below
                    ? "It goes just under that row, and no other row's number changes. Recorded under your name."
                    : "For one Signet missed when it read the RFP. Give it a number and it goes in that place in the list. Saved under your name."}
              </DialogDescription>
            </DialogHeader>
            <FormField label={heading ? "The heading, as the RFP words it" : "What the RFP asks"}>
              <Textarea value={v.text} onChange={(e) => set("text")(e.target.value)} rows={heading ? 2 : 4} ref={atStart} className="max-h-[30dvh] font-reading text-reading sm:max-h-[40dvh]" />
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
                <FormField label="Requirement level">
                  <ChoiceSelect value={v.mandatory_level} onValueChange={set("mandatory_level")} options={LEVEL_OPTIONS} />
                </FormField>
              )}
              <FormField label="Type" hint={others ? `This row only. To change Type on ${pickedRows}, use Mark as.` : undefined}>
                <ChoiceSelect value={v.kind} onValueChange={set("kind")} options={KIND_OPTIONS} />
              </FormField>
            </div>
            {!editing && v.kind === "question" && (
              // 44 px to a touch, the whole line pressable (Design, D-342).
              <label className="-my-1 flex w-fit items-center gap-2 text-table pointer-coarse:min-h-11">
                <Checkbox checked={withWords} onCheckedChange={(c) => setWithWords(c === true)} />
                Include the question&apos;s words in the response
              </label>
            )}
            {details && (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField label="Category" hint="Sets the expert and who decides the gate.">
                    <ChoiceSelect value={details.category} onValueChange={setDetail("category")} options={categoryOptions(values?.details?.category)} />
                  </FormField>
                  <FormField label="Answer type">
                    <ChoiceSelect value={details.response_type} onValueChange={setDetail("response_type")} options={RESPONSE_OPTIONS} />
                  </FormField>
                </div>
                <div className="grid gap-4 sm:grid-cols-3">
                  <FormField label="Characters" optional hint="The most allowed.">
                    <Input value={details.character_limit} onChange={(e) => setDetail("character_limit")(e.target.value)} inputMode="numeric" autoComplete="off" />
                  </FormField>
                  <FormField label="Pages" optional hint="The most allowed.">
                    <Input value={details.page_limit} onChange={(e) => setDetail("page_limit")(e.target.value)} inputMode="decimal" autoComplete="off" />
                  </FormField>
                  <FormField label="Weight" optional hint="1 to 100. Leave blank for none.">
                    <Input value={details.evaluation_weight} onChange={(e) => setDetail("evaluation_weight")(e.target.value)} inputMode="decimal" autoComplete="off" />
                  </FormField>
                </div>
                <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_7rem]">
                  <FormField label="Answer sheet" optional hint="For a response spreadsheet: the sheet its answer fills.">
                    <Input value={details.answer_sheet} onChange={(e) => setDetail("answer_sheet")(e.target.value)} autoComplete="off" />
                  </FormField>
                  <FormField label="Cell" optional hint="Like B12.">
                    <Input value={details.answer_cell} onChange={(e) => setDetail("answer_cell")(e.target.value)} autoComplete="off" className="font-mono" />
                  </FormField>
                </div>
              </>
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
export function RemoveRequirement({ rfpId, requirementId, name, words, remove, restore, onRemoved }: { rfpId: string; requirementId: string; name: string; words: string; remove: Act; restore?: (rfp_id: string, requirement_id: string) => Promise<GateActionResult>; onRemoved: () => void }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const { offer } = useUndo();
  // D-352: the toast names the row by its first words, and its Undo (and ⌘Z) puts it back.
  const go = () => {
    const fd = new FormData();
    fd.set("requirement_id", requirementId);
    setError(null);
    start(async () => {
      const r = await remove(rfpId, fd);
      if (!r.ok) return setError(r.message);
      const message = `Removed: ${firstWords(words)}`;
      if (restore) offer({ message, undo: async () => { const u = await restore(rfpId, requirementId); if (!u.ok) router.refresh(); return u; } });
      else toast(message);
      setOpen(false);
      onRemoved();
    });
  };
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
            <AlertDialogDescription>It leaves the question list, drafting and the exports. The record keeps it. If Signet reads the RFP again, it will not add it back.</AlertDialogDescription>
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
              onClick={go}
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
/**
 * `heading`: D-427, the row is a heading cut from the question below it (one passage), so Join puts the heading's
 * words back in front of the question, and the heading leaves the list. `from`: the open row, so the button names
 * the other row in both cases; the dialog's title names the pair.
 */
export function JoinWithNext({ label, rfpId, requirementId, name, next, join, startOpen = false, heading, from, unjoin, onDone }: { label?: string; rfpId: string; requirementId: string; name: string; next: { id: string; name: string; text: string }; join: Act; startOpen?: boolean; heading?: string; from?: string; unjoin?: (rfp_id: string, batch: string) => Promise<{ ok: boolean; message: string }>; onDone?: () => void }) {
  const [open, setOpen] = useState(startOpen);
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
        {label ?? `Join ${from === next.id ? name : next.name}`}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {heading === undefined ? `Join ${next.name} into ${name}?` : `Join ${name} into ${next.name}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {heading === undefined ? `These words go on the end of ${name}, and ${next.name} leaves the list.` : `These words go in front of ${next.name}, and ${name} leaves the list.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <blockquote className="max-w-measure border-l-2 border-border pl-3 text-table text-pretty text-muted-foreground">{heading ?? next.text}</blockquote>
          {error && (
            <FormError>
              {error}
            </FormError>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button pending={pending} onClick={() => run(join, { requirement_id: requirementId, next_id: next.id }, () => { setOpen(false); onDone?.(); }, undefined, { undo: unjoin })}>
              Join
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Split's kind choices: the kinds, with a heading at each of its levels, as "heading:2". */
const PART_OPTIONS = [...KIND_OPTIONS.filter((o) => o.value !== "heading"), ...HEADING_OPTIONS.map((o) => ({ value: `heading:${o.value}`, label: o.label }))];
const partKind = (v: string) => ({ kind: v.split(":")[0], level: v.split(":")[1] ?? "" });

/** Each word of a row's text, with where it starts, so a press gives the server a character offset. */
function wordsOf(text: string): Array<{ at: number; word: string }> {
  return [...text.matchAll(/\S+/g)].map((m) => ({ at: m.index ?? 0, word: m[0] }));
}

/**
 * D-262. The row's own words, cut in two at the word the person presses: a heading the reading
 * joined to the paragraph under it, say. Each part gets a kind. The server keeps the row's
 * drafts, owner and gate on the part that is a question, and says so, or refuses in a sentence.
 */
export function SplitRow({ rfpId, row, split, unsplit, startOpen = false }: { rfpId: string; row: { id: string; name: string; text: string; kind: string; heading_level: number | null }; split: Act; unsplit?: (rfp_id: string, batch: string) => Promise<{ ok: boolean; message: string }>; startOpen?: boolean }) {
  const words = wordsOf(row.text);
  const own = row.kind === "heading" ? `heading:${row.heading_level ?? 1}` : row.kind;
  const [open, setOpen] = useState(startOpen);
  const [at, setAt] = useState<number | null>(null);
  const [first, setFirst] = useState(own);
  const [second, setSecond] = useState(own);
  const [suggest, setSuggest] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const { offer } = useUndo();
  const pick = (i: number) => {
    const head = row.text.slice(0, i).trim();
    setAt(i);
    // A short first part with no closing punctuation, or in capitals ("MISTAKES:"), reads as a title: it is suggested as a
    // heading, and the rest keeps the row's kind.
    const title = head.split(/\s+/).length <= 12 && (!/[.:;?!]$/.test(head) || (/\p{Lu}/u.test(head) && head === head.toUpperCase()));
    const suggested = title ? (row.kind === "heading" ? own : "heading:2") : own;
    setSuggest(title ? suggested : null);
    setFirst(suggested);
    setSecond(row.kind === "heading" ? "boilerplate" : own);
  };
  const go = () => {
    if (at === null) return setError("Choose the word the second row starts with.");
    const a = partKind(first);
    const b = partKind(second);
    const fd = new FormData();
    for (const [k, v] of Object.entries({ requirement_id: row.id, at: String(at), first_kind: a.kind, first_level: a.level, second_kind: b.kind, second_level: b.level })) fd.set(k, v);
    setError(null);
    start(async () => {
      const r: { ok: boolean; message: string; batch?: string } = await split(rfpId, fd);
      if (!r.ok) return setError(r.message);
      const batch = r.batch;
      // Rule 9: the toast takes it back, while nobody has worked on either row since.
      if (unsplit && batch) offer({ message: r.message, undo: async () => { const u = await unsplit(rfpId, batch); if (!u.ok) router.refresh(); return u; } });
      else toast(r.message);
      setOpen(false);
    });
  };
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => {
          setError(null);
          setAt(null);
          setOpen(true);
        }}
      >
        Split…
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Split {row.name} in two</DialogTitle>
            <DialogDescription>Press the word the second row starts with. Both rows keep the RFP&apos;s own words. The part that is a question keeps any drafts, owner and gate. Recorded under your name.</DialogDescription>
          </DialogHeader>
          <div role="group" aria-label="The row's words" className="max-h-60 overflow-y-auto rounded-md border border-border p-3 font-reading text-reading text-pretty">
            {words.map((w, i) =>
              i === 0 ? (
                <span key={w.at}>{w.word} </span>
              ) : (
                <span key={w.at}>
                  {at === w.at && <span aria-hidden className="mr-1 inline-block h-[1.1em] w-0.5 translate-y-0.5 bg-primary" />}
                  <button type="button" aria-pressed={at === w.at} onClick={() => pick(w.at)} className={`rounded-sm px-0.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring ${at === w.at ? "bg-muted underline underline-offset-4" : ""}`}>
                    {w.word}
                  </button>{" "}
                </span>
              ),
            )}
          </div>
          {at !== null && (
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="First row is" hint={suggest && first === suggest ? "Suggested: it reads as a title." : undefined}>
                <ChoiceSelect value={first} onValueChange={setFirst} options={PART_OPTIONS} />
              </FormField>
              <FormField label="Second row is">
                <ChoiceSelect value={second} onValueChange={setSecond} options={PART_OPTIONS} />
              </FormField>
            </div>
          )}
          {error && <FormError>{error}</FormError>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Keep it whole
            </Button>
            <Button type="button" pending={pending} onClick={go}>
              Split
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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

/** D-306: the picked rows' "How required" set back: one act per value they had before, since each act sets one. */
async function levelsBack(rfpId: string, rows: ReadonlyArray<{ id: string; mandatory: string }>, set: Act): Promise<{ ok: boolean; message: string }> {
  const groups = new Map<string, string[]>();
  for (const r of rows) groups.set(r.mandatory, [...(groups.get(r.mandatory) ?? []), r.id]);
  const failed: string[] = [];
  for (const [level, ids] of groups) {
    const fd = new FormData();
    fd.set("requirement_ids", ids.join(","));
    fd.set("mandatory_level", level);
    const r = await set(rfpId, fd);
    if (!r.ok) failed.push(r.message);
  }
  if (failed.length) return { ok: false, message: failed.join(" ") };
  return { ok: true, message: rows.length === 1 ? "Put back as it was." : `Put ${rows.length} back as they were.` };
}

/** D-578: the picked rows' category set back: one act per category they had before, since each act sets one. */
async function categoriesBack(rfpId: string, rows: ReadonlyArray<{ id: string; category: string }>, set: Act): Promise<{ ok: boolean; message: string }> {
  const groups = new Map<string, string[]>();
  for (const r of rows) groups.set(r.category, [...(groups.get(r.category) ?? []), r.id]);
  const failed: string[] = [];
  for (const [category, ids] of groups) {
    const fd = new FormData();
    fd.set("requirement_ids", ids.join(","));
    fd.set("category", category);
    const r = await set(rfpId, fd);
    if (!r.ok) failed.push(r.message);
  }
  if (failed.length) return { ok: false, message: failed.join(" ") };
  return { ok: true, message: rows.length === 1 ? "Put back as it was." : `Put ${rows.length} back as they were.` };
}

type PickedRow = { id: string; kind: string; heading_level: number | null; mandatory: string; category: string };

/**
 * The picked rows' kind and "How required", in one go: "Mark as" Question to answer, Instruction, Boilerplate or
 * Heading 1 to 4, and (D-306) "How required" Mandatory to Unknown. Each change offers Undo on its toast. A refusal or a
 * partial change comes back as a toast in a sentence. On a phone both lists share one bottom sheet (D-287).
 */
export function MarkPicked({ rfpId, rows, change, setLevels, setCategories, onDone }: { rfpId: string; rows: PickedRow[]; change: Act; setLevels?: Act; setCategories?: Act; onDone: () => void }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  // D-578 (Design): on a phone the categories are a page of their own in the sheet, with Back.
  const [sheetPage, setSheetPage] = useState<"marks" | "category">("marks");
  const drag = useDragSheet({ onDown: () => setOpen(false) });
  const finish = (r: { ok: boolean; message: string }, undo: (() => Promise<{ ok: boolean; message: string }>) | null) => {
    if (r.ok && undo) offer({ message: r.message, undo });
    else toast(r.message);
    if (r.ok) onDone();
    else router.refresh();
  };
  // Rule 9: the triggers never grey out; a press while one runs does nothing.
  const mark = (kind: string, level: string) => {
    if (pending) return;
    setOpen(false);
    const fd = new FormData();
    fd.set("requirement_ids", rows.map((r) => r.id).join(","));
    fd.set("kind", kind);
    fd.set("heading_level", level);
    // Undo puts back the rows this press could change: the ones not already the kind picked.
    const before = rows.filter((r) => r.kind !== kind || (kind === "heading" && String(r.heading_level ?? 1) !== level));
    start(async () => finish(await change(rfpId, fd), before.length ? () => kindsBack(rfpId, before, change) : null));
  };
  const setLevel = (level: string) => {
    if (pending || !setLevels) return;
    setOpen(false);
    const fd = new FormData();
    fd.set("requirement_ids", rows.map((r) => r.id).join(","));
    fd.set("mandatory_level", level);
    // Undo puts each row this press could change back to its own value. A heading keeps its own, so it never changes.
    const before = rows.filter((r) => r.kind !== "heading" && r.mandatory !== level);
    start(async () => finish(await setLevels(rfpId, fd), before.length ? () => levelsBack(rfpId, before, setLevels) : null));
  };
  // D-578: the category a gate shows in the gates export, set on many rows at once. A heading keeps its own.
  const setCategory = (category: string) => {
    if (pending || !setCategories) return;
    setOpen(false);
    const fd = new FormData();
    fd.set("requirement_ids", rows.map((r) => r.id).join(","));
    fd.set("category", category);
    const before = rows.filter((r) => r.kind !== "heading" && r.category !== category);
    start(async () => finish(await setCategories(rfpId, fd), before.length ? () => categoriesBack(rfpId, before, setCategories) : null));
  };
  const categories = categoryOptions();
  // D-578 (Design): what the picked rows have now, so a press says what it replaces: their one category, else Mixed.
  const rowsOwn = rows.filter((r) => r.kind !== "heading");
  const shared = rowsOwn.length && rowsOwn.every((r) => r.category === rowsOwn[0].category) ? rowsOwn[0].category : null;
  const nowWords = shared ? (categories.find((o) => o.value === shared)?.label ?? shared) : rowsOwn.length ? "Mixed" : null;
  const forRows = rows.length === 1 ? "the selected row" : `${rows.length} rows`;

  if (phone) {
    const row = "flex h-11 w-full items-center rounded-sm px-2 text-left text-body outline-none hover:bg-surface-hover focus-visible:focus-ring";
    const group = (title: string, items: Array<{ key: string; label: string; run: () => void }>) => (
      <div role="group" aria-label={title} className="border-t border-border px-2 py-2">
        <p className="px-2 pb-1 text-meta font-semibold text-muted-foreground">{title}</p>
        {items.map((o) => (
          <button key={o.key} type="button" className={row} onClick={o.run}>
            {o.label}
          </button>
        ))}
      </div>
    );
    return (
      <Sheet
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setSheetPage("marks");
        }}
      >
        <SheetTrigger aria-busy={pending || undefined} className={buttonVariants({ size: "sm" })}>
          Mark as
          <ChevronDown aria-hidden />
        </SheetTrigger>
        <SheetContent side="bottom" showCloseButton={false} style={drag.style} className="max-h-[80dvh] gap-0">
          <div {...drag.handle} className="shrink-0 touch-none">
            <span aria-hidden className="mx-auto mt-2 block h-1 w-9 rounded-full bg-border-strong" />
            <div className="flex items-center gap-2 py-1 pr-1 pl-4">
              {sheetPage === "category" && (
                <button type="button" aria-label="Back" onClick={() => setSheetPage("marks")} className="inline-grid size-11 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring">
                  <ChevronLeft aria-hidden className="size-4" />
                </button>
              )}
              <SheetTitle className="min-w-0 flex-1 truncate">
                {sheetPage === "category" ? `Category for ${forRows}` : rows.length === 1 ? "Mark the selected row" : `Mark ${rows.length} selected rows`}
              </SheetTitle>
              <SheetClose aria-label="Close" className="inline-grid size-11 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring">
                <X aria-hidden className="size-4" />
              </SheetClose>
            </div>
          </div>
          {sheetPage === "category" ? (
            <div role="group" aria-label="Category" className="min-h-0 overflow-y-auto border-t border-border px-2 py-2">
              {categories.map((o) => (
                <button key={o.value} type="button" className={row} onClick={() => setCategory(o.value)}>
                  <span className="flex-1">{o.label}</span>
                  {o.value === shared && <Check aria-label="Now" className="size-4 text-muted-foreground" />}
                </button>
              ))}
            </div>
          ) : (
            <div className="min-h-0 overflow-y-auto">
              {group("Type", MARK_OPTIONS.map((o) => ({ key: o.label, label: o.label, run: () => mark(o.value, o.level) })))}
              {setLevels && group("Requirement level", LEVEL_OPTIONS.map((o) => ({ key: o.value, label: o.label, run: () => setLevel(o.value) })))}
              {setCategories && (
                <div className="border-t border-border px-2 py-2">
                  <button type="button" className={row} onClick={() => setSheetPage("category")}>
                    <span className="flex-1">Category</span>
                    {nowWords && <span className="text-meta text-muted-foreground">{nowWords}</span>}
                    <ChevronRight aria-hidden className="ml-1 size-4 text-muted-foreground" />
                  </button>
                </div>
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>
    );
  }

  // D-535: Requirement level lives in Mark as at every width, as it does in the phone sheet (D-287), so it has one home.
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-busy={pending || undefined} className={buttonVariants({ size: "sm" })}>
        Mark as
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[min(36rem,80dvh)] w-auto min-w-48 overflow-y-auto">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Type</DropdownMenuLabel>
          {MARK_OPTIONS.map((o) => (
            <DropdownMenuItem key={o.label} onClick={() => mark(o.value, o.level)}>
              {o.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        {setLevels && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Requirement level</DropdownMenuLabel>
              {LEVEL_OPTIONS.map((o) => (
                <DropdownMenuItem key={o.value} onClick={() => setLevel(o.value)}>
                  {o.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </>
        )}
        {setCategories && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <span className="flex-1">Category</span>
                {nowWords && <span className="text-meta text-muted-foreground">{nowWords}</span>}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-[min(22rem,60dvh)] overflow-y-auto">
                {categories.map((o) => (
                  <DropdownMenuItem key={o.value} onClick={() => setCategory(o.value)}>
                    <span className="flex-1">{o.label}</span>
                    {o.value === shared && <Check aria-label="Now" className="size-4 text-muted-foreground" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </>
        )}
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
    });
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-busy={pending || undefined} className={buttonVariants({ size: "sm", variant: "outline" })}>
        Writer for {ids.length}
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


/**
 * D-209: "Make this a gate", on a question, an instruction or (D-284) boilerplate, which keeps its kind: the open row from its pane, or the picked rows from
 * the bar. D-578: one press, no dialog and no category to choose. Who answers a gate is the row's
 * Expert, the same for a gate Signet suggested and one a person made, so a category picked here only made the two
 * disagree. Each gate starts open and not sent; sending stays its own act. The toast says what happened, with Undo for
 * the gates the press made new. D-240: a row recorded Not a gate (`again`) opens that gate again, with the decision kept
 * on the record. D-309: `link` draws the press as a link with those words, under a taken-off gate's line. `already`
 * counts the picked rows that were gates before the press, so the toast can say so.
 */
export function MakeGate({ rfpId, rows, mark, unmark, onDone, link, variant = "ghost", already = 0 }: { rfpId: string; rows: Array<{ id: string; name: string; kind: string; again?: boolean }>; mark: Act; unmark?: Act; onDone?: () => void; link?: string; /** The selection bar draws its acts outlined, as Writer for N and More for N are (D-535). */ variant?: "ghost" | "outline"; already?: number }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  /** Undo: the gates this press made come off. */
  const takeBack = async (unmark: Act, made: Array<{ id: string; gate_id: string }>) => {
    const off: string[] = [];
    const failed: string[] = [];
    for (const m of made) {
      const fd = new FormData();
      fd.set("gate_id", m.gate_id);
      const res = await unmark(rfpId, fd);
      if (res.ok) off.push(m.id);
      else failed.push(res.message);
    }
    if (failed.length) return { ok: false, message: failed.join(" ") };
    return { ok: true, message: off.length === 1 ? `${rows.find((r) => r.id === off[0])?.name ?? "It"} is no longer a gate.` : `${off.length} rows removed as gates.` };
  };
  const press = () => {
    if (pending) return;
    start(async () => {
      const failed: string[] = [];
      const made: Array<{ id: string; gate_id: string }> = [];
      let done = 0;
      let last = "";
      for (const r of rows) {
        const fd = new FormData();
        fd.set("requirement_id", r.id);
        const res = await mark(rfpId, fd);
        if (res.ok) {
          if (res.gate_id && !res.reopened) made.push({ id: r.id, gate_id: res.gate_id });
          done++;
          last = res.message;
        } else failed.push(rows.length === 1 ? res.message : `${r.name}: ${res.message}`);
      }
      if (!done) router.refresh();
      if (failed.length && !done) return void toast.error(failed.join(" "));
      const reopened = done - made.length;
      const message = gatesMadeWords(done, last, already, rows.filter((r) => r.kind === "boilerplate").length, made.length ? reopened : 0) + (failed.length ? ` ${failed.join(" ")}` : "");
      // Undo takes back the gates this press made new; a gate opened again stays open, and the toast says so (Design, D-578).
      if (unmark && made.length) offer({ message, undo: () => takeBack(unmark, made) });
      else toast(message);
      onDone?.();
    });
  };
  return link ? (
    <button type="button" onClick={press} aria-busy={pending || undefined} className={cn(LINK_ALONE, "inline-flex min-h-6 w-fit items-center text-table max-sm:min-h-11")}>
      {link}
    </button>
  ) : (
    <Button type="button" size="sm" variant={variant} onClick={press} aria-busy={pending || undefined}>
      {rows.length === 1 ? "Make a gate" : `Make ${rows.length} gates`}
    </Button>
  );
}

/**
 * D-578: what a Make a gate press says. One gate: the server's own sentence. Several: "2 gates made." Then, when some
 * picked rows were gates already, "1 was already a gate.", and (D-284) when boilerplate became a gate, that it stays
 * boilerplate, a review with no draft; and when the press also opened again a gate recorded Not a gate, that Undo leaves
 * that one open. Words the dialog used to say before the press, said once after it.
 */
export function gatesMadeWords(done: number, one: string, already: number, boilerplate: number, reopened = 0): string {
  const head = done === 1 ? one : `${done} gates made.`;
  const again = reopened ? ` ${reopened} reopened ${reopened === 1 ? "gate stays" : "gates stay"} reopened after Undo.` : "";
  const was = already ? ` ${already} ${already === 1 ? "was already a gate" : "were already gates"}.` : "";
  const plain = boilerplate ? ` ${boilerplate === done ? (done === 1 ? "It stays" : "They stay") : boilerplate === 1 ? "1 stays" : `${boilerplate} stay`} Boilerplate: a review, with no draft.` : "";
  return `${head}${was}${plain}${again}`;
}

/** D-209: a gate a person made, taken off while nobody has decided it. */
export function TakeOffGate({ rfpId, gateId, name, unmark }: { rfpId: string; gateId: string; name: string; unmark: Act }) {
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
        Remove as a gate
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {name} as a gate?</AlertDialogTitle>
            <AlertDialogDescription>It stays on the list as a requirement. The record keeps that it was a gate.</AlertDialogDescription>
          </AlertDialogHeader>
          {error && <FormError>{error}</FormError>}
          <AlertDialogFooter>
            <AlertDialogCancel>Keep the gate</AlertDialogCancel>
            <Button pending={pending} onClick={() => run(unmark, { gate_id: gateId }, () => setOpen(false))}>
              Remove as a gate
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** A heading as the move menu names it: as the response writes it, and as the toast names it. */
const headingLine = (h: { source_label: string | null; text: string }) => headingWords({ requirement_text: h.text, source_label: h.source_label });

type Heading = { id: string; source_label: string | null; text: string; heading_level: number | null };
type GateRow = { id: string; name: string; text: string };

/**
 * D-535. "More for N" on the selection bar: the acts used less often, so the bar no longer scrolls an act out of sight; a narrow bar wraps.
 * - Move under… (D-313, D-349): every heading in the document's order, indented by its level, or Top of the list. The
 *   rows go to the end of the one picked and keep their words, page link and gates.
 * - Make one gate from these… (D-402): two or more open gates become one, in a dialog.
 * - Join rows (D-282, D-569): any rows picked become one; the row with work on it, else the first, keeps its id.
 * A refusal says why in a toast; a move or a join comes with Undo. On a touch screen it is a bottom sheet, never a
 * submenu inside a menu; both are drawn and CSS picks one, so the server and the browser agree. The menu and the sheet
 * are modal, and each press reads the pick from the current props, never a copy taken when they opened.
 */
export function PickedMore({ rfpId, ids, headings, gates, move, unmove, join, unjoin, oneGate, separate, onDone }: { rfpId: string; ids: string[]; headings: Heading[]; gates: GateRow[]; move?: Act; unmove?: Undoable; join?: Act; unjoin?: Undoable; oneGate?: OneGateAct; separate?: SeparateAct; onDone: () => void }) {
  const { run } = useAct(rfpId);
  const [sheet, setSheet] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  // The dialog opens once the menu or the sheet has closed, so focus goes to the dialog and not back to More (D-535).
  const gateNext = useRef(false);
  const [gateKey, setGateKey] = useState(0);
  const drag = useDragSheet({ onDown: () => setSheet(false) });
  const picked = new Set(ids);
  const choices = headings.filter((h) => !picked.has(h.id));
  const canMove = !!move;
  const canGate = !!oneGate && gates.length > 1;
  const canJoin = !!join && ids.length > 1;
  if (!canMove && !canGate && !canJoin) return null;

  const moveTo = (under: string) => move && run(move, { requirement_ids: ids.join(","), under }, onDone, undefined, { undo: unmove, refused: "toast" });
  const joinAll = () => join && run(join, { requirement_ids: ids.join(",") }, onDone, undefined, { undo: unjoin, refused: "toast" });
  // A ref, not state: the menu reports it has closed in the same press as the item, before a render.
  const closed = (open: boolean) => {
    if (open || !gateNext.current) return;
    gateNext.current = false;
    setGateKey((k) => k + 1);
    requestAnimationFrame(() => setGateOpen(true));
  };
  const title = `More for ${ids.length}`;
  const moveLabel = `Move ${ids.length === 1 ? "the row" : `${ids.length} rows`} to the end of:`;
  const indent = (h: Heading) => ({ paddingLeft: `${0.5 + ((h.heading_level ?? 1) - 1) * 1}rem` });
  const sheetRow = "flex min-h-11 w-full items-center rounded-sm px-2 text-left text-body outline-none hover:bg-surface-hover focus-visible:focus-ring";

  return (
    <>
      <DropdownMenu onOpenChange={closed}>
        <DropdownMenuTrigger className={cn(buttonVariants({ size: "sm", variant: "outline" }), "pointer-coarse:hidden")}>
          {title}
          <ChevronDown aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-56">
          {canMove && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Move under…</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-96 w-auto max-w-[min(28rem,calc(100vw-2rem))] min-w-56 overflow-y-auto">
                <DropdownMenuItem onClick={() => moveTo(TOP_OF_LIST)}>Top of the list</DropdownMenuItem>
                <DropdownMenuSeparator />
                {choices.length === 0 ? (
                  <p className="px-2 py-1.5 text-meta text-muted-foreground">To move rows under a heading, first mark a row as a heading.</p>
                ) : (
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>{moveLabel}</DropdownMenuLabel>
                    {choices.map((h) => (
                      <DropdownMenuItem key={h.id} onClick={() => moveTo(h.id)} style={indent(h)}>
                        <span className="truncate">{headingLine(h)}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                )}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          {canGate && <DropdownMenuItem onClick={() => (gateNext.current = true)}>Make one gate from these…</DropdownMenuItem>}
          {canJoin && <DropdownMenuItem onClick={joinAll}>Join rows</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>

      <Sheet open={sheet} onOpenChange={setSheet}>
        <SheetTrigger className={cn(buttonVariants({ size: "sm", variant: "outline" }), "hidden pointer-coarse:inline-flex")}>
          {title}
          <ChevronDown aria-hidden />
        </SheetTrigger>
        <SheetContent side="bottom" showCloseButton={false} style={drag.style} className="max-h-[80dvh] gap-0">
          <div {...drag.handle} className="shrink-0 touch-none">
            <span aria-hidden className="mx-auto mt-2 block h-1 w-9 rounded-full bg-border-strong" />
            <div className="flex items-center gap-2 py-1 pr-1 pl-4">
              <SheetTitle className="min-w-0 flex-1 truncate">{title}</SheetTitle>
              <SheetClose aria-label="Close" className="inline-grid size-11 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring">
                <X aria-hidden className="size-4" />
              </SheetClose>
            </div>
          </div>
          <div className="min-h-0 overflow-y-auto">
            {(canGate || canJoin) && (
              <div className="border-t border-border px-2 py-2">
                {canGate && (
                  <button type="button" className={sheetRow} onClick={() => ((gateNext.current = true), setSheet(false), closed(false))}>
                    Make one gate from these…
                  </button>
                )}
                {canJoin && (
                  <button type="button" className={sheetRow} onClick={() => (setSheet(false), joinAll())}>
                    Join rows
                  </button>
                )}
              </div>
            )}
            {canMove && (
              <div role="group" aria-label="Move under…" className="border-t border-border px-2 py-2">
                <p className="px-2 pb-1 text-meta font-semibold text-muted-foreground">Move under…</p>
                <button type="button" className={sheetRow} onClick={() => (setSheet(false), moveTo(TOP_OF_LIST))}>
                  Top of the list
                </button>
                {choices.length === 0 ? (
                  <p className="px-2 py-1.5 text-meta text-muted-foreground">To move rows under a heading, first mark a row as a heading.</p>
                ) : (
                  choices.map((h) => (
                    <button key={h.id} type="button" className={sheetRow} style={indent(h)} onClick={() => (setSheet(false), moveTo(h.id))}>
                      <span className="truncate">{headingLine(h)}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>

      {oneGate && <MakeOneGate key={gateKey} rfpId={rfpId} rows={gates} make={oneGate} separate={separate} onDone={onDone} open={gateOpen} onOpenChange={setGateOpen} />}
    </>
  );
}

