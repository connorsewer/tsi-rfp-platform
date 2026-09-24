"use client";

import { LoaderCircle, Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { label } from "./labels";
import { TIMEZONES } from "./timezones";

export interface RfpDetailsValues {
  rfp_id: string;
  rfp_name: string;
  issuer_name: string;
  solicitation_number: string;
  line_of_business: string;
  entity: string;
  submission_deadline: string;
  submission_timezone: string;
  questions_deadline: string;
}

/**
 * The RFP's own details, fixed in place from the header: a typo in the name, a due date
 * that moved, the wrong line or entity. Extraction and Zoho fill them first; a person
 * corrects them here, and the change is recorded under their name.
 */
export function RfpDetailsDialog({ values, lines, entities, save }: { values: RfpDetailsValues; lines: readonly string[]; entities: readonly string[]; save: (fd: FormData) => Promise<{ ok: boolean; message: string }> }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(values);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const text = (k: keyof RfpDetailsValues) => ({ value: v[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => setV((s) => ({ ...s, [k]: e.target.value })) });
  const set = (k: keyof RfpDetailsValues) => (x: string) => setV((s) => ({ ...s, [k]: x }));
  const zones: Array<{ value: string; label: string }> = TIMEZONES.map(([z, t]) => ({ value: z, label: t }));
  if (v.submission_timezone && !zones.some((z) => z.value === v.submission_timezone)) zones.unshift({ value: v.submission_timezone, label: v.submission_timezone });

  return (
    <>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="shrink-0 text-muted-foreground"
        aria-label="Edit RFP details"
        title="Edit name, issuer, dates, line and entity"
        onClick={() => {
          setV(values);
          setError(null);
          setOpen(true);
        }}
      >
        <Pencil aria-hidden />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData();
              for (const [k, x] of Object.entries(v)) fd.set(k, x);
              setError(null);
              start(async () => {
                const r = await save(fd);
                if (!r.ok) return setError(r.message);
                toast(r.message);
                setOpen(false);
                router.refresh();
              });
            }}
          >
            <DialogHeader>
              <DialogTitle>RFP details</DialogTitle>
              <DialogDescription>Recorded under your name. A later Zoho import won&rsquo;t overwrite what you set here.</DialogDescription>
            </DialogHeader>
            <FormField label="Name">
              <Input {...text("rfp_name")} autoComplete="off" />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Issuer">
                <Input {...text("issuer_name")} autoComplete="off" />
              </FormField>
              <FormField label="Solicitation number">
                <Input {...text("solicitation_number")} autoComplete="off" />
              </FormField>
              <FormField label="Line of business">
                <ChoiceSelect value={v.line_of_business} onValueChange={set("line_of_business")} placeholder="Choose a line" options={lines.map((l) => ({ value: l, label: label(l) }))} />
              </FormField>
              <FormField label="Entity">
                <ChoiceSelect value={v.entity} onValueChange={set("entity")} placeholder="Choose the entity" options={entities.map((x) => ({ value: x, label: label(x) }))} />
              </FormField>
              <FormField label="Due">
                <Input type="datetime-local" {...text("submission_deadline")} />
              </FormField>
              <FormField label="Time zone">
                <ChoiceSelect value={v.submission_timezone} onValueChange={set("submission_timezone")} placeholder="Eastern until set" options={zones} />
              </FormField>
              <FormField label="Questions due">
                <Input type="datetime-local" {...text("questions_deadline")} />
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
              <Button type="submit" disabled={pending}>
                {pending && <LoaderCircle aria-hidden className="animate-spin" />}
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
