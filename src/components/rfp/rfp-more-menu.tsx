"use client";

import Link from "@/components/ui/link";
import { Ellipsis } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { parseAsBoolean, useQueryState } from "nuqs";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withAdmin } from "@/components/shell/admin-prompt";
import { DeleteRecord } from "@/components/shell/delete-record";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { saveMyRfpViewAction } from "@/app/settings/rfp-view-actions";
import type { RfpView } from "@/lib/domain/enums";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { deleteRfpAction } from "@/app/work/delete-actions";
import { FormError } from "@/components/tsi/form-error";
import { stageGuideFor } from "@/lib/tour/hints";
import { tourHref } from "@/lib/tour/steps";
import { RfpDetailsDialog } from "./details-dialog";
import { ExportItems, type ExportOffer } from "./export-menu";
import { shown } from "@/lib/shell/shown";
import { cn } from "@/lib/utils";

type Act = (fd: FormData) => Promise<{ ok: boolean; message: string }>;

const REASONS = [
  { value: "withdrawn", label: "We withdrew" },
  { value: "cancelled", label: "The issuer cancelled it" },
  { value: "duplicate", label: "This is a duplicate", hint: "It will not count as a bid." },
] as const;

/** D-145: what a super admin's Delete says goes with the RFP. */
export interface RfpRemoval {
  name: string;
  goes: string[];
  stays: string;
  blocked: string | null;
}

/** What the More menu's "Edit RFP details…" opens, for someone whose save works (a super admin, D-111). */
export type RfpDetailsEdit = Pick<React.ComponentProps<typeof RfpDetailsDialog>, "values" | "lines" | "entities" | "roster" | "save">;

/**
 * D-332: what the header folds into this menu when its row has no room. The menu reads what the header is hiding when
 * it opens, so it lists exactly that: on a phone the full name, tier and line of business, an unconfirmed deadline,
 * The RFP and Export; below 1024 px of pane (@5xl) The RFP and Export.
 */
export interface HeaderFold {
  /** "White glove · TSI Canada", or null when there is nothing to say. */
  facts: string | null;
  /** Where an unconfirmed deadline is confirmed (Fields), or null once it is confirmed. */
  confirmHref: string | null;
  /** Export's offer, or null where the header shows no Export. */
  exportOffer: ExportOffer | null;
}

type Folded = { facts: boolean; rfp: boolean; exports: boolean };

/** What the header is hiding right now, read off the header itself so the menu and the header never disagree. */
function foldedNow(): Folded {
  const head = document.querySelector('[data-tour="rfp-header"]');
  const hidden = (sel: string) => {
    const el = head?.querySelector(sel);
    return !!el && !shown(el);
  };
  return { facts: hidden("[data-rfp-facts]"), rfp: hidden("[data-rfp-link]"), exports: hidden("[data-export]") };
}

/**
 * Close, Reopen and a super admin's Download archive and Delete, one click from the RFP header instead of
 * three levels down in the details dialog. Shown only to people whose act will work.
 *
 * D-198 (DESIGN.md rules 1 and 2): the header's name row holds the name, the tier, this menu and Export, so the acts
 * that sat beside the name live here too: "How this stage works" (the tour card a stage's hint pointed at), who's on
 * it (`?assign=1`, the frame's one Assign dialog) and Edit RFP details (the pencil that was).
 */
export function RfpMoreMenu({
  rfpId,
  rfpName,
  close,
  closeState,
  duplicates = [],
  remove,
  details,
  assign = false,
  guide = true,
  fold,
  otherView,
}: {
  /** D-516: the view to offer, "Use Lite" in Full or "Use Full" in Lite; the same setting either way. */
  otherView?: RfpView;
  /** D-332: what the header folds in here when it has no room. */
  fold?: HeaderFold;
  rfpId: string;
  rfpName: string;
  details?: RfpDetailsEdit | null;
  /** Offer "Change deal owner, lead or writer": a writer on an open RFP. */
  assign?: boolean;
  /** Offer "How this stage works": an open RFP (a closed one has no work left to teach). */
  guide?: boolean;
  /** Null when the viewer can't close or reopen. Closing and reopening are two acts (WO-ask, slice D). */
  close: { close: Act; reopen: Act } | null;
  /** "open" offers Close; "by_hand" offers Reopen; "outcome" (closed by an outcome) offers neither. */
  closeState: "open" | "by_hand" | "outcome";
  /** D-144. RFPs this one may copy: the same buyer or number. `crm` marks one linked to the CRM. */
  duplicates?: Array<{ rfp_id: string; name: string; crm: boolean }>;
  remove?: RfpRemoval | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, start] = useTransition();
  const [closing, setClosing] = useState(false);
  const [editing, setEditing] = useState(false);
  // A "the RFP's details" link elsewhere (Draft › Proposal) opens this same form with ?details=true.
  const [asked, setAsked] = useQueryState("details", parseAsBoolean);
  const [deleting, setDeleting] = useState(false);
  const [keep, setKeep] = useState("");
  const [why, setWhy] = useState<string>("withdrawn");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [folded, setFolded] = useState<Folded>({ facts: false, rfp: false, exports: false });

  // D-516: the person's own setting, for every RFP; the page stays, only the bar changes.
  const switchView = (view: RfpView) =>
    start(async () => {
      const r = await saveMyRfpViewAction(view);
      if (r.ok) router.refresh();
      else toast(r.message);
    });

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
  // An RFP closed by its outcome reopens where the outcome is changed, Debrief (rfp/close.ts says the same).
  const changeOutcome = !!close && closeState === "outcome";
  const stage = guide ? stageGuideFor(pathname) : null;
  const stageHref = stage && tourHref({ chapter: stage.chapter, step: stage.step, rfpId });
  const lifecycle = canClose || canReopen || changeOutcome || !!remove;
  const own = lifecycle || !!stageHref || assign || !!details;
  if (!own && !fold) return null;
  const facts = !!fold && folded.facts;
  const rfpItem = !!fold && folded.rfp;
  const top = facts || rfpItem;
  const offer = folded.exports ? (fold?.exportOffer ?? null) : null;
  const exports = !!offer;

  return (
    <>
      <DropdownMenu onOpenChange={(o) => o && setFolded(foldedNow())}>
        {/* With nothing of its own, it shows only where the header folds something in (below @5xl, the pane The RFP leaves). */}
        <DropdownMenuTrigger aria-label="More for this RFP" render={<Button variant="ghost" size="icon-sm" className={cn("shrink-0 text-muted-foreground data-popup-open:bg-surface-hover", !own && "@5xl:hidden")} />}>
          <Ellipsis aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-auto max-w-[min(22rem,calc(100vw-2rem))] min-w-44">
          {top && (
            <DropdownMenuGroup>
              {/* The first line is the group's name, so a screen reader reads it on the way in: the full name the header clamps, then tier and line of business. */}
              {facts && (
                <DropdownMenuLabel className="flex flex-col gap-0.5">
                  <span className="text-foreground">{rfpName}</span>
                  {fold?.facts && <span>{fold.facts}</span>}
                </DropdownMenuLabel>
              )}
              {facts && fold?.confirmHref && <DropdownMenuItem render={<Link href={fold.confirmHref} />}>Deadline not confirmed. Confirm it on Fields</DropdownMenuItem>}
              {rfpItem && <DropdownMenuItem render={<Link href="?rfp=1" scroll={false} />}>The RFP</DropdownMenuItem>}
            </DropdownMenuGroup>
          )}
          {top && (stageHref || assign || details) && <DropdownMenuSeparator />}
          {stageHref && <DropdownMenuItem render={<Link href={stageHref} />}>How this stage works</DropdownMenuItem>}
          {assign && <DropdownMenuItem render={<Link href="?assign=1" scroll={false} />}>Change deal owner, lead or writer</DropdownMenuItem>}
          {details && <DropdownMenuItem onClick={() => setEditing(true)}>Edit RFP details…</DropdownMenuItem>}
          {otherView && <DropdownMenuItem onClick={() => switchView(otherView)}>{otherView === "lite" ? "Use Lite" : "Use Full"}</DropdownMenuItem>}
          {offer && (
            <>
              {(top || stageHref || assign || details) && <DropdownMenuSeparator />}
              {/* No menu inside a menu: Export's items as one headed group. */}
              <DropdownMenuGroup>
                <DropdownMenuLabel>Export</DropdownMenuLabel>
                <ExportItems rfpId={rfpId} {...offer} separate={false} />
              </DropdownMenuGroup>
            </>
          )}
          {lifecycle && (top || stageHref || assign || details || exports) && <DropdownMenuSeparator />}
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
          {/* Everything it holds, as a zip, for a super admin to keep before deleting it. */}
          {remove && <DropdownMenuItem render={<a href={`/api/rfps/${rfpId}/archive`} download />}>Download archive</DropdownMenuItem>}
          {remove && (
            <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
              Delete RFP…
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {details && (
        <RfpDetailsDialog
          {...details}
          open={editing || !!asked}
          onOpenChange={(open) => {
            setEditing(open);
            if (!open && asked) void setAsked(null);
          }}
        />
      )}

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
              <FormField label="Keep this one instead" hint="Its CRM link moves over when this copy has one and the kept RFP does not.">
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
