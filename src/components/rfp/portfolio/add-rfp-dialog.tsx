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

/** Common submission zones (IANA names, so the deadline converts). Canada first: TSI Canada bids there most. */

const SELECT =
  "h-9 w-full rounded-sm border border-input bg-card px-2 text-[15px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";

/** rfps-portfolio.md Add RFP. Controlled so the page's N key can open it. */
export function AddRfpDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const setOpen = onOpenChange;
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [deadline, setDeadline] = useState("");
  const router = useRouter();

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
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
    router.refresh();
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add an RFP</DialogTitle>
          <DialogDescription>
            Enough to open a record. Extraction fills the rest once the package is loaded.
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
              <select id="line_of_business" name="line_of_business" defaultValue="" required className={SELECT}>
                <option value="" disabled>
                  Choose a line of business
                </option>
                {RFP_LINES.map((lob) => (
                  <option key={lob} value={lob}>{label(lob)}</option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="entity">Entity</Label>
              <select id="entity" name="entity" defaultValue="TSI" className={SELECT}>
                {ENTITY.map((e) => (
                  <option key={e} value={e}>{label(e)}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="submission_deadline">Submission deadline</Label>
              <Input id="submission_deadline" name="submission_deadline" type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="submission_timezone">Time zone</Label>
              <select id="submission_timezone" name="submission_timezone" defaultValue="" required={!!deadline} className={SELECT}>
                <option value="" disabled={!!deadline}>{deadline ? "Choose the deadline's time zone" : "Not known yet"}</option>
                {TIMEZONES.map(([zone, text]) => (
                  <option key={zone} value={zone}>
                    {text}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {error && (
            <p id="add-rfp-error" role="alert" className="text-sm font-semibold text-gov-red">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={pending} aria-busy={pending}>
              {pending ? "Adding…" : "Add RFP"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
