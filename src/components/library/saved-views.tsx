"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormError } from "@/components/tsi/form-error";
import { FormField } from "@/components/tsi/form-field";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { FACET_KEYS } from "@/lib/library/facets";
import { cleanParams, type SavedView } from "@/lib/library/view-params";
import { FACET_TITLES, facetLabel } from "./labels";

/**
 * D-264. Saved Library views with a person on them. The View menu lists them; this is the one dialog that
 * saves the filters on now as a view, gives a view to someone, or archives it. A super admin assigns to
 * anyone who signs in to write; a writer keeps their own views to themselves or nobody (lib/library/views.ts).
 */

type Done = Promise<{ ok: boolean; message: string }>;
export interface ViewActs {
  save: (input: { name: string; filters: Record<string, string>; assignee_id: string | null }) => Done;
  assign: (input: { view_id: string; assignee_id: string | null }) => Done;
  archive: (input: { view_id: string }) => Done;
}

export interface SavedViewsProps {
  all: SavedView[];
  me: { personId: string; actorId: string; role: "super_admin" | "writer" | "viewer" };
  /** Writers and super admins who can be given a view, by name. */
  people: { id: string; name: string }[];
  /** Null for a viewer: they open views, they don't change them. */
  acts: ViewActs | null;
}

/** The Library's URL state as a view keeps it: one string per param, lists joined by commas. */
export function paramsOf(p: Partial<Record<string, string[] | string | null>>): Record<string, string> {
  const raw: Record<string, string> = {};
  for (const [k, v] of Object.entries(p)) {
    if (Array.isArray(v) ? v.length : v) raw[k] = Array.isArray(v) ? v.join(",") : (v as string);
  }
  return cleanParams(raw);
}

/** "Trust: Needs review · LOB: ARM", what a view keeps, in the chips' words. */
export function viewWords(params: Record<string, string>, names?: Record<string, string>): string {
  const parts = FACET_KEYS.flatMap((k) => (params[k] ? params[k].split(",").map((v) => `${FACET_TITLES[k]}: ${facetLabel(k, v, names)}`) : []));
  if (params.queue) parts.push(`Queue: ${params.queue === "review" ? "In review" : params.queue === "unreviewed" ? "Never reviewed" : "Review due in 30 days"}`);
  if (params.all) parts.push("Retired shown");
  return parts.join(" · ");
}

/** Whether this person may assign or archive the view: a super admin any, a writer the ones they made. */
export function mayChange(v: SavedView, me: SavedViewsProps["me"]): boolean {
  return me.role === "super_admin" || (me.role === "writer" && v.createdBy === me.actorId);
}

export type ViewDialogMode = { kind: "save"; params: Record<string, string> } | { kind: "assign"; view: SavedView } | { kind: "archive"; view: SavedView };

const NOBODY = "nobody";

export function ViewDialog({ mode, views, names, onClose }: { mode: ViewDialogMode | null; views: SavedViewsProps; names?: Record<string, string>; onClose: () => void }) {
  return (
    <Dialog open={!!mode} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">{mode && views.acts && <ViewForm key={mode.kind === "save" ? "save" : `${mode.kind}:${mode.view.id}`} mode={mode} views={views} acts={views.acts} names={names} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function ViewForm({ mode, views, acts, names, onClose }: { mode: ViewDialogMode; views: SavedViewsProps; acts: ViewActs; names?: Record<string, string>; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const { me } = views;
  const view = mode.kind === "save" ? null : mode.view;
  const [name, setName] = useState("");
  // A writer's new view is theirs to work; a super admin picks who.
  const [who, setWho] = useState(view ? (view.assigneeId ?? NOBODY) : me.role === "super_admin" ? NOBODY : me.personId);
  const roster = me.role === "super_admin" ? views.people : views.people.filter((p) => p.id === me.personId);
  // Someone on the view who can't sign in to write any more still shows, so the menu says the truth.
  const listed = view?.assigneeId && !roster.some((p) => p.id === view.assigneeId) ? [...roster, { id: view.assigneeId, name: view.assigneeName ?? "Someone no longer here" }] : roster;
  const options = [{ value: NOBODY, label: "Nobody" }, ...listed.map((p) => ({ value: p.id, label: p.id === me.personId ? `${p.name} (you)` : p.name }))];
  const assignee = who === NOBODY ? null : who;
  const missing = mode.kind === "save" && !name.trim() ? "Give the view a name." : null;

  const submit = () => {
    setError(null);
    start(async () => {
      const r =
        mode.kind === "save"
          ? await acts.save({ name: name.trim(), filters: mode.params, assignee_id: assignee })
          : mode.kind === "assign"
            ? await acts.assign({ view_id: mode.view.id, assignee_id: assignee })
            : await acts.archive({ view_id: mode.view.id });
      if (!r.ok) return setError(r.message);
      toast(r.message);
      router.refresh();
      onClose();
    });
  };

  const kept = viewWords(mode.kind === "save" ? mode.params : mode.view.params, names);
  const title = mode.kind === "save" ? "Save this view" : mode.kind === "assign" ? `Assign “${mode.view.name}”` : `Archive “${mode.view.name}”?`;
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pending && !missing) submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="text-pretty">
          {mode.kind === "archive"
            ? "It leaves the View menu for everyone. The entries and their owners don't change."
            : "A view keeps filters, not entries: what matches comes in by itself and what is settled drops off. Owners don't change."}
        </DialogDescription>
      </DialogHeader>
      {kept && <p className="text-table text-pretty text-muted-foreground">{kept}</p>}
      {mode.kind === "save" && (
        <FormField label="Name" hint="As the View menu lists it: “ARM facts to check”.">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus autoComplete="off" />
        </FormField>
      )}
      {mode.kind !== "archive" && (
        <FormField label="Assign to" hint={me.role === "super_admin" ? "The person picked sees it under Assigned to me." : "Only a super admin assigns a view to someone else."}>
          <ChoiceSelect value={who} onValueChange={setWho} options={options} />
        </FormField>
      )}
      {error && <FormError>{error}</FormError>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <SubmitButton missing={missing} pending={pending} keys={null} primary={false} variant={mode.kind === "archive" ? "destructive" : undefined}>
          {mode.kind === "save" ? "Save view" : mode.kind === "assign" ? "Assign" : "Archive view"}
        </SubmitButton>
      </DialogFooter>
    </form>
  );
}
