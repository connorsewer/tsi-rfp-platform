"use client";

import { Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormError } from "@/components/tsi/form-error";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

type Said = { ok: boolean; message: string };

const DUE_OPTIONS = [
  { value: "with_bid", label: "With the bid" },
  { value: "on_award", label: "On award" },
  { value: "only_if", label: "Only if…" },
];

/**
 * D-210. Correct a required form: its name, when it is due and, for "Only if", the case. A form the
 * sort took for a repeat of this one is listed under it, each with "List separately". D-419: an exhibit
 * says how it goes to the buyer, with the one press that changes it.
 */
export function FormEdit({
  name,
  timing,
  caseWords,
  merged,
  save,
  separate,
  place,
}: {
  name: string;
  timing: string | null;
  caseWords: string | null;
  merged: Array<{ id: string; name: string }>;
  save: (formData: FormData) => Promise<Said>;
  separate: (id: string) => Promise<Said>;
  /** An exhibit's place: a separate file, or inside the Word file; `move` switches it. */
  place?: { value: "upload" | "appendix"; move: () => Promise<Said> };
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({ name, timing: timing ?? "with_bid", condition: caseWords ?? "" });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (act: () => Promise<Said>, close: boolean) =>
    start(async () => {
      setError(null);
      const r = await act();
      if (!r.ok) return setError(r.message);
      toast(r.message);
      if (close) setOpen(false);
      router.refresh();
    });
  return (
    <>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="text-muted-foreground"
        onClick={() => {
          setDraft({ name, timing: timing ?? "with_bid", condition: caseWords ?? "" });
          setError(null);
          setOpen(true);
        }}
      >
        <Pencil aria-hidden />
        Edit
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (pending) return;
              const fd = new FormData();
              fd.set("name", draft.name);
              fd.set("timing", draft.timing);
              fd.set("condition", draft.timing === "only_if" ? draft.condition : "");
              run(() => save(fd), true);
            }}
          >
            <DialogHeader>
              <DialogTitle>Correct this form</DialogTitle>
              <DialogDescription>Recorded under your name. Sorting the forms again will not change it back.</DialogDescription>
            </DialogHeader>
            <FormField label="Name">
              <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} autoComplete="off" />
            </FormField>
            <FormField label="Due">
              <ChoiceSelect value={draft.timing} onValueChange={(v) => setDraft({ ...draft, timing: v })} options={DUE_OPTIONS} />
            </FormField>
            {draft.timing === "only_if" && (
              <FormField label="Only if" hint="Like “bidding an alternate brand”.">
                <Input value={draft.condition} onChange={(e) => setDraft({ ...draft, condition: e.target.value })} autoComplete="off" />
              </FormField>
            )}
            {place && (
              <div className="grid gap-1.5">
                <p className="text-table">{place.value === "upload" ? "Goes to the buyer as a separate file." : "Goes inside the Word file, on a separate appendix page."}</p>
                <Button type="button" size="sm" variant="outline" className="w-fit" disabled={pending} onClick={() => run(place.move, true)}>
                  {place.value === "upload" ? "Put inside the Word file" : "Make it a separate file"}
                </Button>
              </div>
            )}
            {merged.length > 0 && (
              <div className="grid gap-1.5">
                <p className="text-table">Also asked as</p>
                <ul className="flex flex-col text-table">
                  {merged.map((m) => (
                    <li key={m.id} className="flex items-center justify-between gap-3 border-b border-border py-1 last:border-0">
                      <span className="min-w-0 text-pretty">{m.name}</span>
                      <Button type="button" size="xs" variant="ghost" disabled={pending} onClick={() => run(() => separate(m.id), true)}>
                        List separately
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {error && <FormError>{error}</FormError>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton missing={null} pending={pending} keys={null} primary={false}>
                Save form
              </SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
