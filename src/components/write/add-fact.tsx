"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { addFactAction } from "@/app/content/facts/actions";
import { withAdmin } from "@/components/shell/admin-prompt";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

type Field = "label" | "value" | "where";
const NEEDED: Record<Field, string> = { label: "Name the fact.", value: "Give the value you can vouch for.", where: "Say where the value comes from." };

/**
 * D-303. A super admin adds a fact the library doesn't propose: a founding year, a report's date.
 * The button never greys out: Add says what is missing beside the field (rule 7).
 */
export function AddFact({ people }: { people: Array<{ person_id: string; name: string }> }) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [value, setValue] = useState("");
  const [unit, setUnit] = useState("");
  const [where, setWhere] = useState("");
  const [owner, setOwner] = useState("");
  const [missing, setMissing] = useState<Field[]>([]);
  const [pending, start] = useTransition();
  const router = useRouter();

  const show = (next: boolean) => {
    if (next) {
      setLabel("");
      setValue("");
      setUnit("");
      setWhere("");
      setOwner("");
      setMissing([]);
    }
    setOpen(next);
  };

  const submit = () => {
    const gaps = (Object.entries({ label, value, where }) as Array<[Field, string]>).filter(([, v]) => !v.trim()).map(([k]) => k);
    setMissing(gaps);
    if (gaps.length) return;
    start(async () => {
      const r = await withAdmin(addFactAction)({ label, value_text: value, unit, where, owner_id: owner || null });
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      setOpen(false);
      router.refresh();
    });
  };

  const error = (f: Field) => (missing.includes(f) ? NEEDED[f] : null);
  // Typing in a field clears its error.
  const edit = (f: Field, set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    set(e.target.value);
    if (missing.includes(f)) setMissing(missing.filter((m) => m !== f));
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => show(true)}>
        <Plus aria-hidden />
        Add a fact
      </Button>
      <Dialog open={open} onOpenChange={show}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add a fact</DialogTitle>
            <DialogDescription>A fact TSI states, with the value you can vouch for. Every draft&apos;s number check reads it from now on.</DialogDescription>
          </DialogHeader>
          <form
            id="add-fact"
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <FormField label="Fact" error={error("label")}>
              <Input value={label} onChange={edit("label", setLabel)} placeholder="e.g. Year founded" />
            </FormField>
            <FormField label="Value" error={error("value")}>
              <Input value={value} onChange={edit("value", setValue)} className="tabular-nums" placeholder="e.g. 1970" />
            </FormField>
            <FormField label="Unit" optional hint="What figures of it are counted in, like employees, USD or %. Leave it empty for a year or a date.">
              <Input value={unit} onChange={(e) => setUnit(e.target.value)} />
            </FormField>
            <FormField label="Where it comes from" hint={error("where") ? undefined : "A document or a person, so the next check can find it."} error={error("where")}>
              <Input value={where} onChange={edit("where", setWhere)} />
            </FormField>
            <FormField label="Owner" optional hint="Confirms it when it falls due.">
              <ChoiceSelect value={owner} onValueChange={setOwner} options={people.map((p) => ({ value: p.person_id, label: p.name }))} placeholder="Choose a person" />
            </FormField>
          </form>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => show(false)}>
              Cancel
            </Button>
            {/* Per-field errors say what is missing, so the button's own line stays off. */}
            <SubmitButton form="add-fact" missing={null} hint={false} pending={pending}>
              Add a fact
            </SubmitButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
