"use client";

import { useRouter } from "next/navigation";
import { useQueryState } from "nuqs";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { assignOwner } from "@/app/work/actions";

const SELECT = "h-9 w-full rounded-sm border border-input bg-card px-2 text-[15px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";

export interface OwnerFormProps {
  rfp_id: string;
  actor_id: string;
  owner_id: string | null;
  lead_id: string | null;
  /** From `people`. Empty until the SME list has been imported, so the form falls back to typing a name. */
  roster: Array<{ person_id: string; name: string }>;
  /** Renders the trigger as a small link ("Assign", "Change") for one-line headers. */
  compact?: boolean;
  /** Controlled, with no trigger of its own (the portfolio's row menu and O key open it). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * WO item 5. Sits on the handoff header, because "who owns it" is one of the four
 * questions the header exists to answer.
 */
export function OwnerForm({ rfp_id, actor_id, owner_id, lead_id, roster, compact, open: controlledOpen, onOpenChange }: OwnerFormProps) {
  const [ownOpen, setOwnOpen] = useState(false);
  // `?assign=1` opens the header's dialog, so "Assign an owner and lead" in the stage bar opens it in place.
  const [assignParam, setAssignParam] = useQueryState("assign");
  const controlled = controlledOpen !== undefined;
  const open = controlled ? controlledOpen : ownOpen || assignParam === "1";
  const setOpen = (next: boolean) => {
    if (controlled) return onOpenChange?.(next);
    setOwnOpen(next);
    if (!next && assignParam) void setAssignParam(null);
  };
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const router = useRouter();

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setError(null);
    setPending(true);
    const result = await assignOwner(formData);
    setPending(false);
    if (!result.ok) {
      setError(result.error ?? "Could not set the owner.");
      return;
    }
    setOpen(false);
    router.refresh();
  }

  function field(id: "opportunity_owner_id" | "rfp_lead_id", text: string, current: string | null) {
    if (roster.length === 0) {
      return (
        <div className="grid gap-1.5">
          <Label htmlFor={id}>{text}</Label>
          <Input id={id} name={id} defaultValue={current ?? ""} placeholder="first.last" autoComplete="off" />
        </div>
      );
    }
    return (
      <div className="grid gap-1.5">
        <Label htmlFor={id}>{text}</Label>
        <select id={id} name={id} className={SELECT} defaultValue={current ?? ""}>
          <option value="">{current ? "Keep as is" : "Leave unassigned"}</option>
          {current && <option value="none">Nobody</option>}
          {roster.map((person) => (
            <option key={person.person_id} value={person.person_id}>{person.name}</option>
          ))}
        </select>
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {controlled ? null : compact ? (
        <DialogTrigger className="text-link underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus">{owner_id ? "Change" : "Assign"}</DialogTrigger>
      ) : (
        <DialogTrigger render={<Button variant="outline" size="sm" />}>{owner_id ? "Change owner" : "Assign owner"}</DialogTrigger>
      )}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Owner and lead</DialogTitle>
          <DialogDescription>
            Who is accountable, and who runs the response. Recorded with your name on the audit trail.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          <input type="hidden" name="rfp_id" value={rfp_id} />
          <input type="hidden" name="actor_id" value={actor_id} />
          {field("opportunity_owner_id", "Opportunity owner", owner_id)}
          {field("rfp_lead_id", "RFP lead", lead_id)}
          {roster.length === 0 && (
            <p className="text-xs text-muted-foreground">
              No people have been imported yet, so type a name as first.last. Import the SME list from Settings to pick from the roster.
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm font-semibold text-gov-red">{error}</p>
          )}
          <DialogFooter className="items-center">
            <p className="mr-auto text-xs text-muted-foreground">Records as Nikki Parker</p>
            <Button type="submit" disabled={pending} aria-busy={pending}>
              {pending ? "Saving…" : "Save owner and lead"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
