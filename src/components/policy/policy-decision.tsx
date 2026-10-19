"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/ui/spinner";
import { monthDay } from "@/lib/format/date";
import type { PolicyViewRow } from "@/lib/policy/policy-view";
import type { PolicyEditor } from "@/lib/policy/values";
import { useZone } from "@/components/shell/zone";
import { useChangeConfirm } from "@/components/tsi/change-confirm";

/**
 * D-090. Under an open policy row, for a super admin: approve the value as it is, or change it
 * (which approves the new value), or put the code's proposal back. Lists change in code.
 * Approve takes an optional note and names who approves for whom; going back to the
 * proposal asks first. The named approver isn't enforced: any super admin may approve.
 */
type Result = { ok: boolean; message: string; admin?: true };
export interface PolicyActs {
  editors: Record<string, PolicyEditor>;
  approve: (path: string, note: string | null) => Promise<Result>;
  change: (path: string, value: unknown, note: string | null) => Promise<Result>;
  reset: (path: string) => Promise<Result>;
  /** D-255. What the purge would delete at a retention value, asked before approving one. */
  previewRetention: (path: string, days: number) => Promise<{ ok: true; message: string; count: number; what: string; on: boolean } | { ok: false; message: string }>;
  /** The viewer's name, for "Approving as … for …". */
  me: string;
}

const label = (k: string) => {
  const w = k.replace(/_/g, " ");
  return w.charAt(0).toUpperCase() + w.slice(1);
};
const CHOICE_LABEL: Record<string, string> = { flag: "Flag", reject: "Reject", package_out: "When the package goes out", approved: "As soon as it's approved" };
/** What a choice does, under the picker, where its words alone don't say. */
const CHOICE_EFFECT: Record<string, string> = {
  package_out: "The library counts an approved answer once its package goes out, so only words the client received.",
  approved: "The library counts an answer as soon as it's approved, so other RFPs open now can use it the same day.",
};

export function PolicyDecision({ row, acts }: { row: PolicyViewRow; acts: PolicyActs }) {
  const zone = useZone();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const editor = acts.editors[row.path] ?? null;
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [approving, setApproving] = useState(false);
  const [resetting, setResetting] = useState(false);

  const confirm = useChangeConfirm();
  const retention = row.path.startsWith("retention.");

  /**
   * D-255. Approving a retention value is what lets the nightly purge delete that kind of record,
   * so the person sees what would go, and that it can't come back, before the act runs.
   */
  const deletes = async (days: unknown): Promise<boolean> => {
    if (!retention) return true;
    const n = Number(days);
    if (!Number.isFinite(n)) return true;
    const p = await withAdmin(acts.previewRetention)(row.path, n);
    if (!p.ok) {
      toast.error(p.message);
      return false;
    }
    const today = p.count === 0 ? "None are past that today." : `Today that's ${p.count.toLocaleString("en-US")} of them.`;
    const was = row.approved ? `Deleted after ${row.value}` : "Kept: nothing is deleted while it waits for approval";
    // The row's own note says exactly what goes and what stays.
    return confirm.ask({
      title: `Delete ${p.what} after ${n} ${n === 1 ? "day" : "days"}?`,
      change: { from: was, to: `Deleted after ${n} ${n === 1 ? "day" : "days"}` },
      body: (
        <>
          {row.note && <span className="block">{row.note}</span>}
          <span className="mt-2 block">
            {p.on
              ? `From tonight, the nightly cleanup after 4 a.m. deletes them for good. ${today} Nothing it deletes can be brought back.`
              : `The nightly cleanup is off on this server, so nothing is deleted until whoever runs the server turns it on. From then it deletes them for good. ${today}`}
          </span>
        </>
      ),
      confirm: p.on ? "Approve and start deleting" : "Approve",
      keep: row.approved ? "Cancel" : "Keep it waiting",
      destructive: p.on,
    });
  };

  // The warning is answered before the act's transition starts, so nothing spins while it is open.
  const run = async (act: () => Promise<Result>, after?: () => void, days?: unknown) => {
    if (days !== undefined && !(await deletes(days))) return;
    start(async () => {
      const r = await withAdmin(act)();
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      after?.();
      router.refresh();
    });
  };

  const openEditor = () => {
    const raw = row.raw;
    setDraft(
      editor?.kind === "map"
        ? Object.fromEntries(editor.keys.map((k) => [k, String((raw as Record<string, number>)[k] ?? "")]))
        : { value: String(raw ?? "") },
    );
    setNote("");
    setEditing(true);
  };

  const valueOf = (): unknown => {
    if (!editor) return row.raw;
    if (editor.kind === "choice") return draft.value;
    if (editor.kind === "text") return draft.value.trim();
    if (editor.kind === "number") return draft.value.trim() === "" ? NaN : Number(draft.value);
    return Object.fromEntries(editor.keys.map((k) => [k, (draft[k] ?? "").trim() === "" ? NaN : Number(draft[k])]));
  };

  // A sentence is read in the row above; the button doesn't repeat it.
  const approveLabel = editor?.kind === "text" ? "Approve" : `Approve ${row.value}`;

  if (editing && editor) {
    const number = (key: string, name: string) => (
      <label key={key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="w-28 shrink-0 text-muted-foreground">{name}</span>
        <Input
          type="number"
          inputMode="decimal"
          min={editor.kind === "number" || editor.kind === "map" ? editor.min : undefined}
          max={editor.kind === "number" || editor.kind === "map" ? editor.max : undefined}
          step={editor.kind === "number" || editor.kind === "map" ? editor.step : undefined}
          value={draft[key] ?? ""}
          onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
          className="h-7 w-32 tabular-nums"
          autoFocus={key === (editor.kind === "map" ? editor.keys[0] : "value")}
        />
      </label>
    );
    return (
      <form
        className="flex flex-col gap-2 pt-1"
        onSubmit={(e) => {
          e.preventDefault();
          const value = valueOf();
          run(() => acts.change(row.path, value, note.trim() || null), () => setEditing(false), value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            setEditing(false);
          }
        }}
      >
        {editor.kind === "choice" ? (
          <label className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="w-28 shrink-0 text-muted-foreground">Value</span>
            <ChoiceSelect value={draft.value} onValueChange={(v) => setDraft({ value: String(v) })} options={editor.options.map((o) => ({ value: o, label: CHOICE_LABEL[o] ?? label(o) }))} />
            {CHOICE_EFFECT[draft.value] && <span className="basis-full text-pretty text-muted-foreground sm:basis-auto">{CHOICE_EFFECT[draft.value]}</span>}
          </label>
        ) : editor.kind === "text" ? (
          <label className="flex flex-wrap items-start gap-x-2 gap-y-1">
            <span className="w-28 shrink-0 pt-1 text-muted-foreground">Value</span>
            <Textarea value={draft.value ?? ""} onChange={(e) => setDraft({ value: e.target.value })} maxLength={editor.max} rows={3} className="max-w-md" autoFocus />
          </label>
        ) : editor.kind === "number" ? (
          number("value", "Value")
        ) : (
          editor.keys.map((k) => number(k, label(k)))
        )}
        <label className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="w-28 shrink-0 text-muted-foreground">Why</span>
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" maxLength={500} className="h-7 max-w-80" />
        </label>
        <div className="flex items-center gap-2 pt-1">
          <Button type="submit" size="sm" disabled={pending}>
            {pending && <Spinner />}
            Save and approve
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </div>
        {confirm.dialog}
      </form>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1">
      {row.approved ? (
        <p className="text-meta text-muted-foreground">
          Approved by {row.approved.by}
          {row.approved.at && `, ${monthDay(row.approved.at, zone)}`}.{row.approved.note && ` ${row.approved.note}`}
        </p>
      ) : (
        <Popover
          open={approving}
          onOpenChange={(o) => {
            setApproving(o);
            if (o) setNote("");
          }}
        >
          {/* The label carries the value, which can be long: it wraps inside a narrow Value column rather than running out of it. */}
          <PopoverTrigger render={<Button size="xs" variant="outline" disabled={pending} className="h-auto min-h-6 max-w-full py-0.5 text-left whitespace-normal" />}>
            {approveLabel}
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80">
            <form
              className="flex flex-col gap-2.5 text-table"
              onSubmit={(e) => {
                e.preventDefault();
                run(() => acts.approve(row.path, note.trim() || null), () => setApproving(false), row.raw);
              }}
            >
              <p className="text-meta text-muted-foreground">
                Approving as <span className="text-foreground">{acts.me}</span>
                {row.approver && row.approver !== acts.me ? (
                  <>
                    {" "}
                    for <span className="text-foreground">{row.approver}</span>
                  </>
                ) : null}
                .
              </p>
              <label className="flex flex-col gap-1">
                <span>Note</span>
                <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" maxLength={500} className="h-7" autoFocus />
              </label>
              <span className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => setApproving(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" pending={pending}>
                  {approveLabel}
                </Button>
              </span>
            </form>
          </PopoverContent>
        </Popover>
      )}
      {editor && (
        <Button size="xs" variant="ghost" disabled={pending} onClick={openEditor}>
          Change
        </Button>
      )}
      {row.approved && (
        <Button size="xs" variant="ghost" disabled={pending} onClick={() => setResetting(true)}>
          Back to proposal
        </Button>
      )}
      <AlertDialog open={resetting} onOpenChange={setResetting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Back to the proposal for {row.setting}?</AlertDialogTitle>
            <AlertDialogDescription>
              The approval{row.approved ? ` by ${row.approved.by}` : ""} is withdrawn, and the code&rsquo;s proposed value applies again, pending approval.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep the approval</AlertDialogCancel>
            <Button variant="destructive" pending={pending} onClick={() => run(() => acts.reset(row.path), () => setResetting(false))}>
              Back to proposal
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {!editor && <span className="text-meta text-tertiary">Lists change in code.</span>}
      {confirm.dialog}
    </div>
  );
}
