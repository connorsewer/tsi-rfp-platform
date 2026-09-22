"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { label } from "@/components/rfp/labels";
import { LINE_OF_BUSINESS } from "@/lib/domain/enums";
import { createRfp } from "./actions";

export function AddRfpDialog() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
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
    router.refresh();
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>Add RFP</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add an RFP</DialogTitle>
          <DialogDescription>
            Enough to open a record. Extraction fills the rest once the package is loaded.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="rfp_name">Name</Label>
            <Input id="rfp_name" name="rfp_name" required aria-required="true" aria-invalid={error ? true : undefined} aria-describedby={error ? "add-rfp-error" : undefined} autoComplete="off" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="issuer_name">Issuer</Label>
            <Input id="issuer_name" name="issuer_name" required aria-required="true" aria-invalid={error ? true : undefined} aria-describedby={error ? "add-rfp-error" : undefined} autoComplete="off" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="line_of_business">Line of business</Label>
            <select
              id="line_of_business"
              name="line_of_business"
              defaultValue="ARM"
              className="h-9 rounded-sm border border-input bg-card px-2 text-[15px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
            >
              {LINE_OF_BUSINESS.map((lob) => (
                <option key={lob} value={lob}>{label(lob)}</option>
              ))}
            </select>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="submission_deadline">Submission deadline</Label>
              <Input id="submission_deadline" name="submission_deadline" type="datetime-local" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="submission_timezone">Timezone</Label>
              <Input id="submission_timezone" name="submission_timezone" placeholder="MT" autoComplete="off" />
            </div>
          </div>
          {error && (
            <p id="add-rfp-error" role="alert" className="text-sm font-semibold text-gov-red">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={pending} aria-busy={pending}>
              {pending ? "Creating…" : "Create RFP"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
