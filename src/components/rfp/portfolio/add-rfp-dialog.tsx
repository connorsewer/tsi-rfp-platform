"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { label } from "@/components/rfp/labels";
import { TIMEZONES } from "@/components/rfp/timezones";
import { ENTITY } from "@/lib/domain/enums";
import { RFP_LINES } from "@/lib/rfp/entity";
import { createRfp } from "@/app/work/actions";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormError } from "@/components/tsi/form-error";

/** rfps-portfolio.md Add RFP. Controlled so the page's N key can open it. */
export function AddRfpDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const setOpen = onOpenChange;
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [deadline, setDeadline] = useState("");
  const router = useRouter();

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const formData = new FormData(event.currentTarget);
    setError(null);
    setPending(true);
    const result = await createRfp(formData);
    setPending(false);
    if (!result.ok) {
      setError(result.error ?? "Could not create the RFP.");
      return;
    }
    setOpen(false);
    toast("RFP added.");
    // The next step is on the new RFP, so it opens.
    if (result.rfp_id) router.push(`/rfps/${result.rfp_id}`);
    else router.refresh();
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add an RFP</DialogTitle>
          <DialogDescription>
            This is enough to start the RFP. Signet fills in the rest when it reads the RFP&rsquo;s files.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="rfp_name">RFP name</Label>
            <Input id="rfp_name" name="rfp_name" required aria-required="true" aria-invalid={error ? true : undefined} aria-describedby={error ? "add-rfp-error" : undefined} autoComplete="off" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="issuer_name">Issuer</Label>
            <Input id="issuer_name" name="issuer_name" required aria-required="true" aria-invalid={error ? true : undefined} aria-describedby={error ? "add-rfp-error" : undefined} autoComplete="off" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="line_of_business">Line of business</Label>
              <ChoiceSelect id="line_of_business" name="line_of_business" required placeholder="Choose a line of business" options={RFP_LINES.map((lob) => ({ value: lob, label: label(lob) }))} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="entity">Entity</Label>
              <ChoiceSelect id="entity" name="entity" defaultValue="TSI" options={ENTITY.map((e) => ({ value: e, label: label(e) }))} />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="submission_deadline">Submission deadline</Label>
              <Input id="submission_deadline" name="submission_deadline" type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="submission_timezone">Time zone</Label>
              <ChoiceSelect
                id="submission_timezone"
                name="submission_timezone"
                required={!!deadline}
                placeholder={deadline ? "Choose the deadline's time zone" : "Not known yet"}
                options={TIMEZONES.map(([zone, text]) => ({ value: zone, label: text }))}
              />
            </div>
          </div>
          {error && (
            <FormError id="add-rfp-error">
              {error}
            </FormError>
          )}
          <DialogFooter>
            <Button type="submit" pending={pending}>
              Add RFP
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
