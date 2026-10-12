"use client";

import Link from "next/link";
import { Ellipsis } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { DeleteRecord } from "@/components/shell/delete-record";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { deleteRfpAction } from "@/app/work/delete-actions";
import { FormError } from "@/components/tsi/form-error";

type Act = (fd: FormData) => Promise<{ ok: boolean; message: string }>;

const REASONS = [
  { value: "withdrawn", label: "We withdrew" },
  { value: "cancelled", label: "The issuer cancelled it" },
  { value: "duplicate", label: "It's a duplicate", hint: "It won't count as a bid." },
] as const;

/** D-145: what a super admin's Delete says goes with the RFP. */
export interface RfpRemoval {
  name: string;
  goes: string[];
  stays: string;
  blocked: string | null;
}

/**
 * Audit A5-15. Close, Reopen and a super admin's Download archive and Delete, one click from the RFP header instead of
 * three levels down in the details dialog. Shown only to people whose act will work.
 */
export function RfpMoreMenu({
  rfpId,
  rfpName,
  close,
  closeState,
  duplicates = [],
  remove,
}: {
  rfpId: string;
  rfpName: string;
  /** Null when the viewer can't close or reopen. Closing and reopening are two acts (WO-ask, slice D). */
  close: { close: Act; reopen: Act } | null;
  /** "open" offers Close; "by_hand" offers Reopen; "outcome" (closed by an outcome) offers neither. */
  closeState: "open" | "by_hand" | "outcome";
  /** D-144. RFPs this one may copy: the same buyer or number. `crm` marks one linked to the CRM. */
  duplicates?: Array<{ rfp_id: string; name: string; crm: boolean }>;
  remove?: RfpRemoval | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [closing, setClosing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [keep, setKeep] = useState("");
  const [why, setWhy] = useState<string>("withdrawn");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const run = (fd: FormData, done?: () => void) => {
    if (!close) return;
    setError(null);
    start(async () => {
      const r = await withAdmin(fd.get("reopen") === "1" ? close.reopen : close.close)(fd);
      if (!r.ok) {
        if (!done) toast.error(r.message);
        return setError(r.message);
      }
      toast(r.message);
      done?.();
      router.refresh();
    });
  };

  const canClose = !!close && closeState === "open";
  const canReopen = !!close && closeState === "by_hand";
  // Design audit B8: an RFP closed by its outcome reopens where the outcome is changed, Debrief (rfp/close.ts says the same).
  const changeOutcome = !!close && closeState === "outcome";
  if (!canClose && !canReopen && !changeOutcome && !remove) return null;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label="More for this RFP" render={<Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground data-popup-open:bg-surface-hover" />}>
          <Ellipsis aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-auto min-w-44">
          {canClose && (
            <DropdownMenuItem
              onClick={() => {
                setWhy("withdrawn");
                setNote("");
                setKeep("");
                setError(null);
                setClosing(true);
              }}
            >
              Close this RFP…
            </DropdownMenuItem>
          )}
          {canReopen && (
            <DropdownMenuItem
              disabled={pending}
              onClick={() => {
                const fd = new FormData();
                fd.set("rfp_id", rfpId);
                fd.set("reopen", "1");
                run(fd);
              }}
            >
              Reopen
            </DropdownMenuItem>
          )}
          {changeOutcome && <DropdownMenuItem render={<Link href={`/rfps/${rfpId}/submission/debrief`} />}>Reopen from Debrief</DropdownMenuItem>}
          {/* G-11c: everything it holds, as a zip, for a super admin to keep before deleting it. */}
          {remove && <DropdownMenuItem render={<a href={`/api/rfps/${rfpId}/archive`} download />}>Download archive</DropdownMenuItem>}
          {remove && (
            <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
              Delete RFP…
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {remove && (
        <DeleteRecord
          what="RFP"
          name={remove.name}
          goes={remove.goes}
          stays={remove.stays}
          id={rfpId}
          idField="rfp_id"
          act={deleteRfpAction}
          after="/rfps"
          blocked={remove.blocked}
          open={deleting}
          onOpenChange={setDeleting}
        />
      )}

      <AlertDialog open={closing} onOpenChange={setClosing}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close {rfpName}?</AlertDialogTitle>
            <AlertDialogDescription>It leaves the live list and Today. Nothing is deleted, and you can reopen it from the same menu.</AlertDialogDescription>
          </AlertDialogHeader>
          <form
            className="contents"
            onSubmit={(e) => {
              e.preventDefault();
              if (pending) return;
              const fd = new FormData();
              fd.set("rfp_id", rfpId);
              fd.set("reason", why);
              fd.set("note", note);
              if (why === "duplicate" && keep) fd.set("keep_rfp_id", keep);
              run(fd, () => setClosing(false));
            }}
          >
            <RadioGroup value={why} onValueChange={(x) => setWhy(String(x))} className="gap-2">
              {REASONS.map((r) => (
                <Label key={r.value} className="flex items-center gap-2 font-normal">
                  <RadioGroupItem value={r.value} />
                  {r.label}
                  {"hint" in r && <span className="text-muted-foreground">· {r.hint}</span>}
                </Label>
              ))}
            </RadioGroup>
            {why === "duplicate" && duplicates.length > 0 ? (
              <FormField label="Keep this one instead" hint="Its CRM link moves over when this copy has one and the kept RFP doesn't.">
                <ChoiceSelect
                  value={keep}
                  onValueChange={setKeep}
                  placeholder="Choose the RFP to keep"
                  options={duplicates.map((d) => ({ value: d.rfp_id, label: d.crm ? `${d.name} · in the CRM` : d.name }))}
                />
              </FormField>
            ) : (
              <FormField label={why === "duplicate" ? "Duplicate of" : "Why, for the record"} optional={why === "duplicate"}>
                <Input value={note} onChange={(e) => setNote(e.target.value)} autoComplete="off" />
              </FormField>
            )}
            {error && closing && (
              <FormError>
                {error}
              </FormError>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it open</AlertDialogCancel>
              <SubmitButton missing={why !== "duplicate" && !note.trim() ? "Say why, for the record." : why === "duplicate" && duplicates.length > 0 && !keep ? "Choose the RFP to keep." : null} pending={pending} keys={null} primary={false} variant="destructive" hintClassName="self-center sm:order-first sm:mr-auto">
                Close RFP
              </SubmitButton>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
