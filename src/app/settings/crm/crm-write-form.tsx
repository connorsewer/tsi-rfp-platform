"use client";

import { countLocale } from "@/lib/format/count";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CrmWritePlan } from "@/lib/crm/write-back";
import { withAdmin } from "@/components/shell/admin-prompt";
import { previewCrmWrite, runCrmWrite, setCrmOwnedWritesAction, setCrmWriteAction } from "./actions";
import { FormError } from "@/components/tsi/form-error";
import { useChangeConfirm } from "@/components/tsi/change-confirm";

/**
 * D-139. See what the app would write to the CRM, field by field, then write it. The first
 * write is a person's choice after seeing it; after that the five-minute sync writes on its own.
 */
export function CrmWriteForm({ started, canWrite, off, whoCan }: { started: boolean; /** A super admin starts it. */ canWrite: boolean; /** Switched off, in the app or on the server. */ off: boolean; /** Who may, in words ("a super admin", or the operator by name). */ whoCan: string }) {
  const router = useRouter();
  const [plan, setPlan] = useState<CrmWritePlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, startRead] = useTransition();
  const [writing, startWrite] = useTransition();

  const read = () => {
    setError(null);
    setPlan(null);
    startRead(async () => {
      const r = await previewCrmWrite();
      if (!r.ok) return setError(r.message);
      setPlan(r.plan);
    });
  };

  const write = () => {
    startWrite(async () => {
      const r = await withAdmin(runCrmWrite)();
      if (!r.ok) return setError(r.message);
      toast(r.message);
      setPlan(null);
      router.refresh();
    });
  };

  const lines = plan?.rows.flatMap((r) => [
    ...r.changes.map((c) => ({ key: `${r.record_id}-${c.api}`, name: r.name, label: c.label, from: c.from, to: c.to, held: null as string | null })),
    ...r.held.map((c) => ({ key: `${r.record_id}-${c.api}-held`, name: r.name, label: c.label, from: c.from, to: c.to, held: c.reason })),
  ]);
  // D-249. Signet's own fields while their switch is off, or a person with no CRM user.
  const waiting = plan?.rows.flatMap((r) => r.waiting.map((c) => ({ key: `${r.record_id}-${c.api}-waiting`, name: r.name, label: c.label, from: c.from, to: c.to, why: c.note ?? "Waits until Signet's own fields are turned on" })));
  // A row with a note can't be written whatever the switch says; the rest wait for it.
  const cannot = plan?.rows.reduce((n, r) => n + r.waiting.filter((c) => c.note).length, 0) ?? 0;
  const waits = (plan?.counts.waiting ?? 0) - cannot;

  return (
    <div className="flex flex-col gap-4">
      {!plan && (
        <span>
          <Button type="button" variant={started ? "ghost" : "default"} pending={reading} onClick={read}>
            {started ? "See what the app writes" : "Preview writing to the CRM"}
          </Button>
        </span>
      )}
      {error && (
        <FormError className="max-w-md">
          {error}
        </FormError>
      )}

      {plan && (
        <div className="flex flex-col gap-5" aria-live="polite">
          <p className="text-table text-pretty">
            {plan.counts.fields > 0
              ? `${countLocale(plan.counts.fields, "field")} to write on ${countLocale(plan.counts.records, "record")}`
              : "Nothing to write; the CRM already matches the app"}
            {plan.counts.held > 0 && `, ${plan.counts.held} not overwritten because they changed in the CRM (a person decides)`}
            {waits > 0 && `, ${waits} of Signet's own waiting`}
            {cannot > 0 && `, ${cannot} can't be written`}. Nothing is written until you write.
          </p>
          {((lines && lines.length > 0) || (waiting && waiting.length > 0)) && (
            <div className="overflow-x-auto">
              <Table aria-label="Fields the app would write to the CRM">
                <TableHeader>
                  <TableRow>
                    <TableHead>RFP</TableHead>
                    <TableHead>Field</TableHead>
                    <TableHead>In the CRM</TableHead>
                    <TableHead>From the app</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lines?.map((l) => (
                    <TableRow key={l.key}>
                      <TableCell className="max-w-60">
                        <span className="block truncate">{l.name}</span>
                      </TableCell>
                      <TableCell>{l.label}</TableCell>
                      <TableCell className="text-muted-foreground">{l.from ?? "Blank"}</TableCell>
                      <TableCell className="text-pretty">
                        {l.to}
                        {/* Held is the safe rule working, not an error: muted, like a waiting row. */}
                        {l.held && <span className="block max-w-72 text-meta text-muted-foreground">Held: {l.held.charAt(0).toLowerCase()}{l.held.slice(1)}</span>}
                      </TableCell>
                    </TableRow>
                  ))}
                  {waiting?.map((l) => (
                    <TableRow key={l.key}>
                      <TableCell className="max-w-60">
                        <span className="block truncate">{l.name}</span>
                      </TableCell>
                      <TableCell>{l.label}</TableCell>
                      <TableCell className="text-muted-foreground">{l.from ?? "Blank"}</TableCell>
                      <TableCell className="text-pretty">
                        {l.to}
                        <span className="block max-w-72 text-meta text-muted-foreground">{l.why}</span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          <span className="inline-flex flex-wrap items-center gap-3">
            {canWrite && !off && plan.counts.fields === 0 ? (
              <span className="text-table text-muted-foreground">Nothing to write.</span>
            ) : canWrite && !off ? (
              <Button type="button" pending={writing} onClick={write}>
                Write {countLocale(plan.counts.fields, "field")}
              </Button>
            ) : (
              <span className="text-table text-muted-foreground">{off ? "Writing to the CRM is off, so nothing is written." : `${whoCan.charAt(0).toUpperCase()}${whoCan.slice(1)} starts writing to the CRM.`}</span>
            )}
            <Button type="button" variant="ghost" disabled={writing} onClick={() => setPlan(null)}>
              Cancel
            </Button>
          </span>
        </div>
      )}
    </div>
  );
}

/** A super admin's off switch for write-back; the sync keeps reading the CRM either way. */
export function CrmWriteSwitch({ off }: { off: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const confirm = useChangeConfirm();
  return (
    <span>
      <Button
        type="button"
        variant={off ? "default" : "outline"}
        pending={pending}
        onClick={async () => {
          // D-255: turning writing on changes records other teams read in the CRM.
          if (
            off &&
            !(await confirm.ask({
              title: "Turn on writing to the CRM?",
              change: { from: "Off: the app only reads the CRM", to: "On: the app writes its changes to the CRM" },
              body: "Once a first write has been made, the sync writes the app's changes to CRM records every five minutes, where sales and everyone else using the CRM see them. Preview writing below to see what it would write.",
              confirm: "Turn on writing",
            }))
          )
            return;
          start(async () => {
            const r = await withAdmin(() => setCrmWriteAction(!off))();
            if (!r.ok) return void toast.error(r.message);
            toast(r.message);
            router.refresh();
          });
        }}
      >
        {off ? "Turn on writing to the CRM" : "Turn off writing to the CRM"}
      </Button>
      {confirm.dialog}
    </span>
  );
}

/** D-249. A super admin's switch for Signet's own fields; off, the preview lists them as waiting. */
export function CrmOwnedWritesSwitch({ on }: { on: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const confirm = useChangeConfirm();
  return (
    <span>
      <Button
        type="button"
        variant="outline"
        pending={pending}
        onClick={async () => {
          if (
            !on &&
            !(await confirm.ask({
              title: "Write Signet's own fields to the CRM too?",
              change: { from: "Signet's own fields wait", to: "Signet's own fields are written" },
              body: "Proposal Lead, RFP Analyst, Complexity, First Draft Ready Date and Reason for Pass are written to CRM records from Signet on the next sync while writing to the CRM is on.",
              confirm: "Write them too",
            }))
          )
            return;
          start(async () => {
            const r = await withAdmin(() => setCrmOwnedWritesAction(!on))();
            if (!r.ok) return void toast.error(r.message);
            toast(r.message);
            router.refresh();
          });
        }}
      >
        {on ? "Stop writing Signet's own fields" : "Write Signet's own fields too"}
      </Button>
      {confirm.dialog}
    </span>
  );
}
