"use client";

import { Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { label } from "./labels";
import { TIMEZONES } from "./timezones";
import { RFX_TYPE_OPTIONS } from "@/lib/rfp/rfx-type";
import { Checkbox } from "@/components/ui/checkbox";
import { ACCOUNT_TYPE, COMPLEXITY, STRATEGIC_VALUE, SUBMISSION_METHOD } from "@/lib/domain/enums";
import { usdCompact } from "@/lib/format/money";
import { writersIn } from "@/components/work/owner-form";
import { FormError } from "@/components/tsi/form-error";
import { Tip } from "@/components/tsi/tip";

/** What a typed dollar amount reads as, for the hint under the field. Null when it doesn't read. */
function valueHint(s: string): string | null {
  const t = s.trim().replace(/^\$/, "").replace(/,/g, "").trim();
  if (!t) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return "Enter dollars, like 1,200,000.";
  return `Reads as ${usdCompact(Number(t))}.`;
}

const choices = (xs: readonly string[]) => xs.map((x) => ({ value: x, label: x === "unknown" ? "Not known" : label(x) }));

/** A set of checkboxes for a field that holds several values. */
function Picks({ legend, options, value, onChange, className }: { legend: string; options: Array<{ value: string; label: string }>; value: string[]; onChange: (v: string[]) => void; className?: string }) {
  return (
    <fieldset className={className}>
      <legend className="mb-1.5 text-table">{legend}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {options.map((o) => (
          <Label key={o.value} className="flex items-center gap-2 font-normal">
            <Checkbox checked={value.includes(o.value)} onCheckedChange={(on) => onChange(on ? [...value, o.value] : value.filter((x) => x !== o.value))} />
            {o.label}
          </Label>
        ))}
      </div>
    </fieldset>
  );
}

export interface RfpDetailsValues {
  rfp_id: string;
  rfp_name: string;
  issuer_name: string;
  /** D-219. Blank until someone sets it; drafts then say the issuer's name. */
  client_short_name: string;
  solicitation_number: string;
  line_of_business: string;
  entity: string;
  submission_deadline: string;
  submission_timezone: string;
  questions_deadline: string;
  /** The CRM's RFP Type; blank when nobody said. */
  rfx_type: string;
  /** The fields the CRM supplies. Choice fields hold the enum value. */
  account_type: string;
  /** Dollars as a plain number ("1200000"), blank when unknown. */
  estimated_annual_value: string;
  estimated_total_value: string;
  strategic_value: string;
  complexity: string;
  /** As typed, comma separated. */
  service_scope: string;
  proposal_writer_ids: string[];
  submission_method: string[];
}

/**
 * The RFP's own details, fixed in place from the header: a typo in the name, a due date
 * that moved, the wrong line or entity. Extraction and the CRM import fill them first; a person
 * corrects them here, and the change is recorded under their name.
 */
type Act = (fd: FormData) => Promise<{ ok: boolean; message: string }>;

export function RfpDetailsDialog({
  values,
  lines,
  entities,
  roster,
  save,
  open: controlledOpen,
  onOpenChange,
}: {
  values: RfpDetailsValues;
  lines: readonly string[];
  entities: readonly string[];
  /** Who can be a proposal writer. */
  roster: Array<{ person_id: string; name: string; writes?: boolean }>;
  save: Act;
  /** Controlled, with no trigger of its own: the RFP's More menu opens it (D-198). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const controlled = controlledOpen !== undefined;
  const open = controlled ? controlledOpen : ownOpen;
  const setOpen = (next: boolean) => (controlled ? onOpenChange?.(next) : setOwnOpen(next));
  const [v, setV] = useState(values);
  const [error, setError] = useState<string | null>(null);
  // Opened from outside, it starts on the RFP as it is now, as the pencil's press does.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open && controlled) {
      setV(values);
      setError(null);
    }
  }
  const [pending, start] = useTransition();
  const router = useRouter();
  const act = (fn: Act, fd: FormData, done: () => void) => {
    setError(null);
    start(async () => {
      const r = await withAdmin(fn)(fd);
      if (!r.ok) return setError(r.message);
      toast(r.message);
      done();
      router.refresh();
    });
  };
  const text = (k: Exclude<keyof RfpDetailsValues, "proposal_writer_ids" | "submission_method">) => ({ value: v[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => setV((s) => ({ ...s, [k]: e.target.value })) });
  const set = (k: keyof RfpDetailsValues) => (x: string) => setV((s) => ({ ...s, [k]: x }));
  const zones: Array<{ value: string; label: string }> = TIMEZONES.map(([z, t]) => ({ value: z, label: t }));
  if (v.submission_timezone && !zones.some((z) => z.value === v.submission_timezone)) zones.unshift({ value: v.submission_timezone, label: v.submission_timezone });
  const writers = writersIn(roster).map((p) => ({ value: p.person_id, label: p.name }));
  // A writer already on the RFP shows, even one the list leaves out.
  for (const id of values.proposal_writer_ids) if (!writers.some((w) => w.value === id)) writers.unshift({ value: id, label: id });

  return (
    <>
      {!controlled && <Tip text={"Edit name, issuer, dates, line, entity and deal details"}><Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="shrink-0 text-muted-foreground"
        aria-label="Edit RFP details"
        onClick={() => {
          setV(values);
          setError(null);
          setOpen(true);
        }}
      >
        <Pencil aria-hidden />
      </Button></Tip>}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData();
              for (const [k, x] of Object.entries(v)) fd.set(k, Array.isArray(x) ? x.join(",") : x);
              act(save, fd, () => setOpen(false));
            }}
          >
            <DialogHeader>
              <DialogTitle>RFP details</DialogTitle>
              <DialogDescription>Recorded under your name. A later CRM import won&rsquo;t overwrite what you set here.</DialogDescription>
            </DialogHeader>
            <FormField label="Name">
              <Input {...text("rfp_name")} autoComplete="off" />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Issuer" className="sm:col-span-2">
                <Input {...text("issuer_name")} autoComplete="off" />
              </FormField>
              <FormField label="Client short name" optional hint="Drafts use it where “the client” would repeat.">
                <Input {...text("client_short_name")} autoComplete="off" maxLength={40} placeholder="FAU" />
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
              <FormField label="RFP type">
                <ChoiceSelect value={v.rfx_type} onValueChange={set("rfx_type")} placeholder="Not set" options={RFX_TYPE_OPTIONS} />
              </FormField>
            </div>
            {/* The deal fields the CRM used to be the only source of. */}
            <div className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
              <FormField label="Account type">
                <ChoiceSelect value={v.account_type} onValueChange={set("account_type")} options={choices(ACCOUNT_TYPE)} />
              </FormField>
              <FormField label="Strategic value">
                <ChoiceSelect value={v.strategic_value} onValueChange={set("strategic_value")} options={choices(STRATEGIC_VALUE)} />
              </FormField>
              <FormField label="Estimated annual value" hint={valueHint(v.estimated_annual_value)}>
                <Input {...text("estimated_annual_value")} inputMode="decimal" autoComplete="off" placeholder="Not known" />
              </FormField>
              <FormField label="Estimated total value" hint={valueHint(v.estimated_total_value)}>
                <Input {...text("estimated_total_value")} inputMode="decimal" autoComplete="off" placeholder="Not known" />
              </FormField>
              <FormField label="Complexity">
                <ChoiceSelect value={v.complexity} onValueChange={set("complexity")} options={choices(COMPLEXITY)} />
              </FormField>
              <FormField label="Service scope" hint="Separate each service with a comma.">
                <Input {...text("service_scope")} autoComplete="off" placeholder="Early out, bad debt" />
              </FormField>
              <Picks className="sm:col-span-2" legend="Submission method" options={choices(SUBMISSION_METHOD)} value={v.submission_method} onChange={(x) => setV((s) => ({ ...s, submission_method: x }))} />
              {writers.length > 0 && (
                <Picks
                  className="sm:col-span-2 max-h-40 overflow-y-auto"
                  legend="Proposal writers"
                  options={writers}
                  value={v.proposal_writer_ids}
                  onChange={(x) => setV((s) => ({ ...s, proposal_writer_ids: x }))}
                />
              )}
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
              <Button type="submit" pending={pending}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
