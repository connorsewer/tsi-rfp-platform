"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { useCanWrite } from "@/components/shell/who-can";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormError } from "@/components/tsi/form-error";
import { SubmitButton } from "@/components/tsi/submit-button";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { ChevronDown } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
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

/**
 * D-509: the expert of one row, or of the rows picked: Signet's suggestion first, then departments, then people, then
 * no expert (the RFP's writer drafts it). The same pick-one list the writer picker uses; Save sends the act.
 */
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
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const id = useId();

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
          <button type="button" onClick={() => setOpen(true)} className={cn(LINK_INLINE, "relative after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-['']")}>
            Change expert
          </button>
        </p>
        {error && <FormError className="text-meta">{error}</FormError>}
      </div>
    );
  }

  const suggested = expert?.suggested && expert.kind === "person" ? expert : null;
  const options = [
    ...(suggested ? [{ value: `person:${suggested.id}`, label: suggested.name, hint: `Signet's suggestion${suggested.area ? `: covers ${suggested.area}` : ""}` }] : []),
    ...departments.map((d) => ({ value: `department:${d.id}`, label: `${d.name} department`, hint: `${d.members} ${d.members === 1 ? "person" : "people"}` })),
    ...people.filter((p) => p.id !== suggested?.id).map((p) => ({ value: `person:${p.id}`, label: p.department ? `${p.name}, ${p.department}` : p.name })),
    { value: "none", label: "No expert", hint: "The writer drafts it, and nobody is asked." },
  ];
  const submit = () =>
    start(async () => {
      const r = await set(value);
      if (!r.ok) return setError(r.message);
      toast(r.message);
      setOpen(false);
      setValue("");
      setError(null);
      router.refresh();
    });

  return (
    <form
      className="flex flex-col gap-2 text-table"
      onSubmit={(e) => {
        e.preventDefault();
        if (value && !pending) submit();
      }}
    >
      <label htmlFor={id} className="text-muted-foreground">
        {label}
      </label>
      <ChoiceSelect id={id} value={value} onValueChange={setValue} placeholder="Choose a person or department" options={options} className="w-auto" />
      {error && <FormError className="text-meta">{error}</FormError>}
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton missing={value ? null : "Choose who to save."} pending={pending} keys={null} primary={false} variant="outline" className="h-7 gap-1" hintClassName="order-last basis-full">
          Save expert
        </SubmitButton>
        <Button type="button" size="sm" variant="ghost" onClick={() => (setOpen(false), setError(null))}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** D-509: the expert for the rows picked, from the picked-rows bar, as "Assign N to" names a writer. */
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
  const [pending, start] = useTransition();
  const router = useRouter();
  const give = (expert: string) => {
    if (pending) return;
    const fd = new FormData();
    fd.set("requirement_ids", ids.join(","));
    fd.set("expert", expert);
    start(async () => {
      const r = await set(rfpId, fd);
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      onDone();
      router.refresh();
    });
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-busy={pending || undefined} className={buttonVariants({ size: "sm", variant: "outline" })}>
        Expert for {ids.length}
        <ChevronDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 w-auto min-w-48 overflow-y-auto">
        {departments.length > 0 && (
          <DropdownMenuGroup>
            <DropdownMenuLabel>Departments</DropdownMenuLabel>
            {departments.map((d) => (
              <DropdownMenuItem key={d.id} onClick={() => give(`department:${d.id}`)}>
                {d.name} department
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        )}
        <DropdownMenuGroup>
          <DropdownMenuLabel>People</DropdownMenuLabel>
          {people.map((p) => (
            <DropdownMenuItem key={p.id} onClick={() => give(`person:${p.id}`)}>
              {p.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => give("none")}>No expert: the writer drafts it</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
