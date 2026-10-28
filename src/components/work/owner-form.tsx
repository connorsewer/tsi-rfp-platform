"use client";

import { RecordsAs } from "@/components/tsi/human-act";
import { useRouter } from "next/navigation";
import { useQueryState } from "nuqs";
import { useState } from "react";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { assignOwner } from "@/app/work/actions";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE } from "@/components/tsi/text-link";

export interface OwnerFormProps {
  rfp_id: string;
  actor_id: string;
  owner_id: string | null;
  lead_id: string | null;
  /** D-149: who drafts the answers (the RFP's first proposal writer; the CRM's analyst when it came from there). */
  writer_id?: string | null;
  /** From `people` (pickerRoster). Empty until the SME list has been imported, so the form falls back to typing a name. */
  roster: Array<{ person_id: string; name: string; writes?: boolean }>;
  /** Renders the trigger as a small link ("Assign", "Change") for one-line headers. */
  compact?: boolean;
  /** No trigger of its own: `?assign=1` opens it (the RFP frame's, D-198, reached from Who works on it, the More menu and Today). */
  bare?: boolean;
  /** Controlled, with no trigger of its own (the portfolio's row menu and O key open it). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * A super admin's way to name someone not on People yet, right from the picker, so assigning
   * them is one save (Nikki, 10-07: "I can't add someone who isn't already in the system").
   */
  addPerson?: (fd: FormData) => Promise<{ ok: boolean; message: string; person_id?: string }>;
}

type Role = "opportunity_owner_id" | "rfp_lead_id" | "writer_id";
/** The picker's "Someone not on People yet". */
const NEW = "__new__";
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/** Who a writer picker offers: people with a writer or super admin sign-in, or everyone while nobody has one yet. */
export const writersIn = <P extends { writes?: boolean }>(roster: P[]): P[] => (roster.some((p) => p.writes) ? roster.filter((p) => p.writes) : roster);

/**
 * WO item 5. Sits on the handoff header, because "who owns it" is one of the four
 * questions the header exists to answer.
 */
export function OwnerForm({ rfp_id, actor_id, owner_id, lead_id, writer_id, roster, compact, bare, open: controlledOpen, onOpenChange, addPerson }: OwnerFormProps) {
  const [ownOpen, setOwnOpen] = useState(false);
  // `?assign=1` opens the RFP frame's dialog, so "Assign a deal owner and lead" in the stage bar opens it in place.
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
  // The picks start on who holds each role now, and Save waits for a change.
  const [picks, setPicks] = useState({ opportunity_owner_id: owner_id ?? "", rfp_lead_id: lead_id ?? "", writer_id: writer_id ?? "" });
  const current = { opportunity_owner_id: owner_id ?? "", rfp_lead_id: lead_id ?? "", writer_id: writer_id ?? "" };
  const roles = writer_id === undefined ? (["opportunity_owner_id", "rfp_lead_id"] as const) : (["opportunity_owner_id", "rfp_lead_id", "writer_id"] as const);
  const [newNames, setNewNames] = useState<Record<Role, string>>({ opportunity_owner_id: "", rfp_lead_id: "", writer_id: "" });
  const changed = roles.filter((k) => (picks[k] === NEW ? !!newNames[k].trim() : picks[k].trim() !== current[k]));
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setPicks(current);
      setNewNames({ opportunity_owner_id: "", rfp_lead_id: "", writer_id: "" });
      setError(null);
    }
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (changed.length === 0) return;
    setError(null);
    setPending(true);
    const chosen = { ...picks };
    // Someone new goes on People first (once, if two roles name them), then the save assigns them.
    const added = new Map<string, string>();
    for (const k of changed) {
      if (chosen[k] !== NEW) continue;
      const typed = newNames[k].trim().replace(/\s+/g, " ");
      const key = typed.toLowerCase();
      const known = roster.find((p) => p.name.toLowerCase() === key)?.person_id ?? added.get(key);
      if (known) {
        chosen[k] = known;
        continue;
      }
      const fd = new FormData();
      fd.set("name", typed);
      const r = addPerson ? await addPerson(fd) : { ok: false, message: "Only a super admin can add people." };
      if (!r.ok || !r.person_id) {
        setPending(false);
        setError(r.message);
        return;
      }
      added.set(key, r.person_id);
      chosen[k] = r.person_id;
    }
    const formData = new FormData();
    formData.set("rfp_id", rfp_id);
    formData.set("actor_id", actor_id);
    // A blank field keeps the role as it is; "none" clears it.
    for (const k of changed) formData.set(k, chosen[k].trim() || "none");
    const result = await assignOwner(formData);
    setPending(false);
    if (!result.ok) {
      setError(result.error ?? "Could not set the owner.");
      return;
    }
    setOpen(false);
    router.refresh();
  }

  function field(id: Role, text: string) {
    const held = current[id];
    if (roster.length === 0) {
      return (
        <div className="grid gap-1.5">
          <Label htmlFor={id}>{text}</Label>
          <Input id={id} value={picks[id]} onChange={(e) => setPicks((s) => ({ ...s, [id]: e.target.value }))} placeholder="first.last" autoComplete="off" />
        </div>
      );
    }
    // Nikki 10-07: in name order, whatever order the roster was read in.
    const options = [...(id === "writer_id" ? writersIn(roster) : roster)].sort(byName).map((person) => ({ value: person.person_id, label: person.name }));
    if (held && !options.some((o) => o.value === held)) options.unshift({ value: held, label: held });
    if (held) options.push({ value: "none", label: "Nobody" });
    if (addPerson) options.push({ value: NEW, label: "Someone not on People yet" });
    return (
      <div className="grid gap-1.5">
        <Label htmlFor={id}>{text}</Label>
        <ChoiceSelect id={id} value={picks[id]} onValueChange={(v) => setPicks((s) => ({ ...s, [id]: v }))} placeholder="Unassigned" options={options} />
        {picks[id] === NEW && (
          <Input
            aria-label={`${text}: their full name`}
            value={newNames[id]}
            onChange={(e) => setNewNames((s) => ({ ...s, [id]: e.target.value }))}
            placeholder="Full name"
            autoComplete="off"
            autoFocus
          />
        )}
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {controlled || bare ? null : compact ? (
        <DialogTrigger className={LINK_ALONE}>{owner_id ? "Change" : "Assign"}</DialogTrigger>
      ) : (
        <DialogTrigger render={<Button variant="outline" size="sm" />}>{owner_id ? "Change deal owner" : "Assign a deal owner and lead"}</DialogTrigger>
      )}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{writer_id === undefined ? "Deal owner and lead" : "Who works on it"}</DialogTitle>
          <DialogDescription>
            {writer_id === undefined
              ? "The salesperson who owns the deal, and who runs the response. Recorded with your name on the audit trail."
              : "The salesperson who owns the deal, who runs the response, and who writes it. Questions no expert owns go to the writer. Recorded with your name on the audit trail."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          {field("opportunity_owner_id", "Deal owner")}
          {field("rfp_lead_id", "RFP lead")}
          {writer_id !== undefined && field("writer_id", "Writer")}
          {roster.length === 0 && (
            <p className="text-meta text-muted-foreground">
              No people have been imported yet, so type a name as first.last. Import the expert list from Settings to pick from the roster.
            </p>
          )}
          {roles.some((k) => picks[k] === NEW) && (
            <p className="text-meta text-muted-foreground">Saving adds them to People. Their title and email can go on there later.</p>
          )}
          {error && (
            <FormError>{error}</FormError>
          )}
          <DialogFooter className="items-center">
            <RecordsAs actorName="Nikki Parker" className="mr-auto text-meta" />
            <Button type="submit" disabled={changed.length === 0} pending={pending}>
              {writer_id === undefined ? "Save deal owner and lead" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
