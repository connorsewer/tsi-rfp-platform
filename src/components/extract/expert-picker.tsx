"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type RefObject } from "react";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { toast } from "sonner";
import { useCanWrite } from "@/components/shell/who-can";
import { FormError } from "@/components/tsi/form-error";
import { SubmitButton } from "@/components/tsi/submit-button";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { ChevronDown } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import type { QuestionExpert } from "@/lib/write/experts";
import { cn } from "@/lib/utils";

type Result = { ok: boolean; message: string };

export type ExpertPerson = { id: string; name: string; department: string | null };
export type ExpertDepartment = { id: string; name: string; members: number };

/** "person:<id>", "department:<id>" or "none": what the act takes, and what the picker's value is. */
export const expertValue = (e: QuestionExpert | null): string => (!e ? "" : e.kind === "none" ? "none" : `${e.kind}:${e.id}`);

/** The words for a row's expert: "Neil Carter", "Legal department", "No expert · writer drafts it". */
export function expertLabel(e: QuestionExpert | null): string {
  if (!e) return "No expert yet";
  if (e.kind === "none") return "No expert · writer drafts it";
  return e.kind === "department" ? `${e.name} department` : e.name;
}

type Choice = { value: string; label: string; hint: string | null };
type Group = { name: string; choices: Choice[] };

/**
 * D-509, as the mockup Connor approved (12 Nov): People (Signet's suggestion first), then Departments, then No expert.
 * A department with nobody in it cannot answer, so it is not offered.
 */
function expertGroups(expert: QuestionExpert | null, people: ExpertPerson[], departments: ExpertDepartment[]): Group[] {
  const suggested = expert?.suggested && expert.kind === "person" ? expert : null;
  const first = suggested ? people.find((p) => p.id === suggested.id) ?? { id: suggested.id, name: suggested.name, department: suggested.area } : null;
  return [
    { name: "People", choices: [...(first ? [first] : []), ...people.filter((p) => p.id !== first?.id)].map((p) => ({ value: `person:${p.id}`, label: p.name, hint: p.department })) },
    { name: "Departments", choices: departments.filter((d) => d.members > 0).map((d) => ({ value: `department:${d.id}`, label: `${d.name} department`, hint: `${d.members} ${d.members === 1 ? "person" : "people"}` })) },
    { name: "Or", choices: [{ value: "none", label: "No expert: the writer drafts it", hint: null }] },
  ].filter((g) => g.choices.length > 0);
}

/** "Signet suggested Neil Carter, who covers IT security." for a row nobody has chosen for yet. */
export function suggestedLine(expert: QuestionExpert | null): string | null {
  if (!expert?.suggested || expert.kind !== "person") return null;
  return `Signet suggested ${expert.name}${expert.area ? `, who covers ${expert.area}` : ""}.`;
}

/**
 * The one list every expert picker shows: a find box, the groups, and Save expert. Nothing is saved until Save: the
 * suggestion is not chosen for the person.
 */
function ExpertChoices({ groups, onSave, onCancel, pending, error }: { groups: Group[]; onSave: (value: string) => void; onCancel: () => void; pending: boolean; error: string | null }) {
  const [value, setValue] = useState("");
  const [find, setFind] = useState("");
  const id = useId();
  const words = find.trim().toLowerCase();
  const shown = groups
    .map((g) => ({ ...g, choices: g.name === "Or" || !words ? g.choices : g.choices.filter((c) => `${c.label} ${c.hint ?? ""}`.toLowerCase().includes(words)) }))
    .filter((g) => g.choices.length > 0);
  const many = groups.reduce((n, g) => n + g.choices.length, 0) > 8;
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (value && !pending) onSave(value);
      }}
    >
      {many && <Input aria-label="Find a person or department" placeholder="Find a person or department…" value={find} onChange={(e) => setFind(e.target.value)} autoFocus />}
      <RadioGroup aria-label="Expert" value={value} onValueChange={(v) => setValue(String(v))} className="-mx-1 flex max-h-72 flex-col overflow-y-auto">
        {shown.map((g) => (
          <div key={g.name} role="group" aria-labelledby={`${id}-${g.name}`} className="flex flex-col">
            <span id={`${id}-${g.name}`} className="px-2 pt-2 pb-1 text-meta text-muted-foreground">
              {g.name}
            </span>
            {g.choices.map((c) => (
              <Radio.Root
                key={c.value}
                value={c.value}
                className="flex min-h-8 items-center justify-between gap-4 rounded-sm px-2 text-left outline-none hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2 data-checked:bg-surface-selected pointer-coarse:min-h-11"
              >
                <span className="min-w-0">{c.label}</span>
                {c.hint && <span className="shrink-0 whitespace-nowrap text-muted-foreground">{c.hint}</span>}
              </Radio.Root>
            ))}
          </div>
        ))}
        {!shown.some((g) => g.name !== "Or") && <p className="px-2 py-1 text-muted-foreground">Nobody matches.</p>}
      </RadioGroup>
      {error && <FormError className="text-meta">{error}</FormError>}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <SubmitButton missing={value ? null : "Choose who to save."} pending={pending} keys={null} hintClassName="order-last basis-full">
          Save expert
        </SubmitButton>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Sends the act and closes on success; the row and the bar both use it. */
function useSaveExpert(set: (expert: string) => Promise<Result>, done: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const save = (value: string) =>
    start(async () => {
      const r = await set(value);
      if (!r.ok) return setError(r.message);
      toast(r.message);
      setError(null);
      done();
      router.refresh();
    });
  return { save, pending, error, clear: () => setError(null) };
}

/**
 * D-509: Change expert… from the row's More menu opens this beside the row, as the approved mockup shows. It is placed
 * by the row's own More button, so the picker stays where the person pressed.
 */
export function ExpertPopover({
  name,
  expert,
  people,
  departments,
  set,
  open,
  onOpenChange,
  anchor,
}: {
  name: string;
  expert: QuestionExpert | null;
  people: ExpertPerson[];
  departments: ExpertDepartment[];
  set: (expert: string) => Promise<Result>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: RefObject<HTMLElement | null>;
}) {
  const s = useSaveExpert(set, () => onOpenChange(false));
  const line = suggestedLine(expert);
  return (
    <Popover open={open} onOpenChange={(o) => (onOpenChange(o), s.clear())}>
      <PopoverContent anchor={anchor} align="start" side="left" className="w-80">
        <PopoverHeader>
          <PopoverTitle>Expert for {name}</PopoverTitle>
          {line && <PopoverDescription>{line}</PopoverDescription>}
        </PopoverHeader>
        <ExpertChoices groups={expertGroups(expert, people, departments)} onSave={s.save} onCancel={() => onOpenChange(false)} pending={s.pending} error={s.error} />
      </PopoverContent>
    </Popover>
  );
}

/** D-509: the expert line in an opened row; Change expert opens the same list in place. */
export function ExpertPicker({
  expert,
  people,
  departments,
  set,
  startOpen = false,
  label = "Expert",
}: {
  expert: QuestionExpert | null;
  people: ExpertPerson[];
  departments: ExpertDepartment[];
  set: (expert: string) => Promise<Result>;
  startOpen?: boolean;
  label?: string;
}) {
  const canWrite = useCanWrite();
  const [open, setOpen] = useState(startOpen);
  const s = useSaveExpert(set, () => setOpen(false));

  const shown = (
    <span className={cn(expert?.suggested || !expert || expert.kind === "none" ? "text-muted-foreground" : undefined)}>
      {expertLabel(expert)}
      {expert?.suggested && expert.kind === "person" && <span className="text-muted-foreground">, suggested{expert.area ? ` for ${expert.area}` : ""}</span>}
    </span>
  );
  if (!canWrite) return <p className="flex flex-wrap items-baseline gap-x-2 text-table"><span className="text-muted-foreground">{label}</span>{shown}</p>;

  if (!open) {
    return (
      <div className="flex flex-col gap-1 text-table">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-muted-foreground">{label}</span>
          {shown}
          <button type="button" onClick={() => setOpen(true)} className={cn(LINK_INLINE, "relative after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-[''] pointer-coarse:after:-inset-y-3")}>
            Change expert
          </button>
        </p>
        {s.error && <FormError className="text-meta">{s.error}</FormError>}
      </div>
    );
  }
  return (
    <div className="flex max-w-sm flex-col gap-1 text-table">
      <span className="text-muted-foreground">{label}</span>
      <ExpertChoices groups={expertGroups(expert, people, departments)} onSave={s.save} onCancel={() => (setOpen(false), s.clear())} pending={s.pending} error={s.error} />
    </div>
  );
}

/** D-509: the expert for the rows picked, from the picked-rows bar, beside "Writer for N". The same list as one row's. */
export function ExpertForPicked({
  rfpId,
  ids,
  people,
  departments,
  set,
  onDone,
}: {
  rfpId: string;
  ids: string[];
  people: ExpertPerson[];
  departments: ExpertDepartment[];
  set: (rfp_id: string, formData: FormData) => Promise<Result>;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const s = useSaveExpert(
    (expert) => {
      const fd = new FormData();
      fd.set("requirement_ids", ids.join(","));
      fd.set("expert", expert);
      return set(rfpId, fd);
    },
    () => (setOpen(false), onDone()),
  );
  return (
    <Popover open={open} onOpenChange={(o) => (setOpen(o), s.clear())}>
      <PopoverTrigger aria-busy={s.pending || undefined} className={buttonVariants({ size: "sm", variant: "outline" })}>
        Expert for {ids.length}
        <ChevronDown aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <PopoverHeader>
          <PopoverTitle>Expert for {ids.length} {ids.length === 1 ? "row" : "rows"}</PopoverTitle>
        </PopoverHeader>
        <ExpertChoices groups={expertGroups(null, people, departments)} onSave={s.save} onCancel={() => setOpen(false)} pending={s.pending} error={s.error} />
      </PopoverContent>
    </Popover>
  );
}
