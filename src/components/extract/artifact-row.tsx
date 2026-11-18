"use client";

import { CHOICE_INPUT } from "@/components/tsi/human-act";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { attachArtifactFile, attachKeyPersonnelAction, clearArtifactAction, markArtifactProvidedAction, removeArtifactAction, takeBackFormAction } from "@/app/rfps/[rfp_id]/requirements/actions";
import type { OwnerPerson } from "@/components/write/owner-sheet";
import { FormWork, type FormReminder, type MoreAct } from "./form-work";
import { CitationList } from "@/components/package/dock";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { Button } from "@/components/ui/button";
import { plural } from "@/lib/format/count";
import { whenDue } from "@/lib/extract/listed-forms";
import type { ArtifactFileView, ArtifactView } from "@/lib/extract/requirements-view";
import type { PersonnelFile, PersonnelState } from "@/lib/library/key-personnel";
import { FormError } from "@/components/tsi/form-error";
import { LINK_INLINE } from "@/components/tsi/text-link";

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function validity(f: ArtifactFileView): string {
  if (!f.valid_through) return "no expiry date";
  if (f.state === "expired") return `expired ${day(f.valid_through)}`;
  return `${f.state === "expiring" ? "expires" : "valid to"} ${day(f.valid_through)}`;
}

/**
 * D-021. One required artifact with one quiet line under it: the library file attached,
 * the file the library would supply, or a way to mark a form provided. Color only when a
 * file is out of date.
 */
export function ArtifactRow({
  rfpId,
  actorId,
  artifact: a,
  canEdit = false,
  people = [],
  reminder,
}: {
  rfpId: string;
  actorId: string;
  artifact: ArtifactView;
  canEdit?: boolean;
  /** D-412: who a form can go to, from People. */
  people?: OwnerPerson[];
  reminder?: FormReminder;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  // D-412: a form out with an expert asks before it is marked or attached: their send closes first.
  const [closing, setClosing] = useState<{ act: typeof attachArtifactFile; fields: Record<string, string | string[]> } | null>(null);
  const out = a.work?.with ?? null;
  // The act running, so only its button shows the Spinner; the others wait disabled.
  const [running, setRunning] = useState<typeof attachArtifactFile | null>(null);
  const busy = (act: typeof attachArtifactFile) => pending && running === act;

  const run = (act: typeof attachArtifactFile, fields: Record<string, string | string[]>, said?: string, closed = false) => {
    if (pending) return;
    if (out && !closed && (act === markArtifactProvidedAction || act === attachArtifactFile || act === attachKeyPersonnelAction)) return setClosing({ act, fields });
    const fd = new FormData();
    fd.set("required_artifact_id", a.id);
    fd.set("actor_id", actorId);
    for (const [k, v] of Object.entries(fields)) for (const one of [v].flat()) fd.append(k, one);
    setError(null);
    setRunning(() => act);
    start(async () => {
      if (closed) {
        const back = await takeBackFormAction(rfpId, fd);
        if (!back.ok) return setError(back.message);
      }
      const r = await act(rfpId, fd);
      if (!r.ok) return setError(r.message);
      toast(said ?? r.message);
      setChoosing(false);
      router.refresh();
    });
  };

  // D-412: a form on the work list has one main button, and its row's other acts go under its More. Elsewhere each act
  // is a button on the row's quiet line, as before.
  const acts: MoreAct[] = [];
  const act = (label: string, onClick: () => void, which: typeof attachArtifactFile | null, variant: "outline" | "ghost" = "ghost") => {
    if (a.work) {
      acts.push({ label, onClick });
      return null;
    }
    return (
      <Button size="xs" variant={variant} disabled={pending && !(which && busy(which))} pending={!!which && busy(which)} onClick={onClick}>
        {label}
      </Button>
    );
  };
  const attach = (f: ArtifactFileView) => act(a.work ? `Attach ${f.title}` : "Attach", () => run(attachArtifactFile, { content_item_id: f.content_item_id }), attachArtifactFile, "outline");
  const remove = () => act("Remove", () => run(clearArtifactAction, {}), clearArtifactAction);

  // D-401: Remove on an expert's copy says what it takes off: the form's mark and its link to the copy. The exhibit stays.
  const removeCopy = () => act("Remove copy", () => run(clearArtifactAction, {}, "Removed. The file is still in Exhibits."), clearArtifactAction);

  // D-024: resumes and bios are chosen per person, so a single suggested file doesn't apply.
  const team = a.personnel;
  const teamAttached = team && a.provided ? team.attached : [];
  const teamStale = teamAttached.filter((f) => f.state !== "current");
  const outdated = (a.attached && (a.attached.state === "expired" || a.attached.state === "replaced")) || teamStale.length > 0;
  const usable = !team && a.suggestion && a.suggestion.state !== "expired" ? a.suggestion : null;
  const choose = (label: string) => act(a.work ? `${label} people…` : label, () => setChoosing(true), null, "outline");

  const due = whenDue(a);
  let line: React.ReactNode = null;
  if (a.kind === "requirement") {
    // Nothing to attach or mark: the row says what it is, and Remove from list is there.
    line = null;
  } else if (team && choosing) {
    line = <PersonnelPicker team={team} pending={pending} onAttach={(ids) => run(attachKeyPersonnelAction, { content_item_id: ids })} onCancel={() => setChoosing(false)} />;
  } else if (teamStale.length) {
    line = (
      <>
        <FormError inline quiet>
          {teamStale.map((f) => staleNote(f, team!.kind)).join(" ")} Choose again before you submit.
        </FormError>
        {team!.proposals.length > 0 && choose("Choose")}
      </>
    );
  } else if (teamAttached.length) {
    line = (
      <>
        <span>
          {fileWord(team!.kind, teamAttached.length)}: {teamAttached.map((f) => f.person).join(", ")}
        </span>
        {choose("Change")}
        {remove()}
      </>
    );
  } else if (team && !a.provided && team.proposals.length) {
    const covering = team.proposals.filter((p) => p.covers).length;
    line = (
      <>
        <span>
          {covering
            ? `${covering} ${covering === 1 ? "person who covers" : "people who cover"} this RFP ${covering === 1 ? "has a" : "have"} current ${fileWord(team.kind, covering).toLowerCase()}`
            : `${team.proposals.length} current ${fileWord(team.kind, team.proposals.length).toLowerCase()} on the People shelf`}
        </span>
        {choose("Choose")}
      </>
    );
  } else if (a.attached && !outdated) {
    line = (
      <>
        <span className={a.attached.state === "expiring" ? "text-attention" : undefined}>
          From the library: {a.attached.title}, {validity(a.attached)}
        </span>
        {remove()}
      </>
    );
  } else if (outdated && a.attached) {
    line = (
      <>
        <span className="text-attention">
          {a.attached.title} {a.attached.state === "replaced" ? "has a newer version" : `has ${validity(a.attached)}`}.
          {usable ? ` Attach ${usable.title} instead.` : " Load the renewed file into the library."}
        </span>
        {usable && attach(usable)}
      </>
    );
  } else if (a.provided && a.expert_copy) {
    // D-401: the expert's file went in for it, as a copy on Exhibits. Remove clears the form; the exhibit stays there.
    line = (
      <>
        <span>
          {a.expert_copy.expert ? `Copy from ${a.expert_copy.expert}` : "Copy from an expert"}
          {a.expert_copy.on_link ? ", sent on the expert link" : ""}
        </span>
        {a.work ? (acts.push({ label: "Open in Exhibits", onClick: () => router.push(`/rfps/${rfpId}/exhibits`) }), null) : (
          <a href={`/rfps/${rfpId}/exhibits`} className={LINK_INLINE}>
            Open in Exhibits
          </a>
        )}
        {removeCopy()}
      </>
    );
  } else if (a.provided) {
    line = (
      <>
        <span>Marked provided{a.provided_note ? ` by ${a.provided_note}` : ""}</span>
        {remove()}
      </>
    );
  } else if (usable) {
    line = (
      <>
        <span>
          In the library: {usable.title}, {validity(usable)}
        </span>
        {attach(usable)}
      </>
    );
  } else if (a.suggestion) {
    line = <FormError inline quiet>The library&rsquo;s {a.suggestion.title} {validity(a.suggestion)}. Load the renewed file first.</FormError>;
  } else {
    line = (
      <>
        {a.wanted && <span>No current {a.wanted} in the library</span>}
        {act("Mark provided", () => run(markArtifactProvidedAction, {}), markArtifactProvidedAction)}
      </>
    );
  }

  return (
    <li data-row={a.id} className="flex flex-col gap-1.5 border-b border-border px-6 py-3">
      <span className="flex items-center gap-2 text-table">
        <span className="font-semibold">{a.name}</span>
        {/* D-150: when it is due, once the forms are sorted. */}
        {/* A form on the work list says where it stands in its chip, so when it is due stays off its row. */}
        {due && !a.work && <span className="text-meta text-muted-foreground">{due}</span>}
        {a.work ? null : a.kind === "requirement" ? null : a.provided && !outdated ? (
          <GovernanceChip family="supports" label="Provided" icon="circle-check" />
        ) : (
          <GovernanceChip family="unverified" label={outdated ? "Out of date" : "Not provided"} icon="circle-dashed" />
        )}
        {/* One the RFP doesn't ask for after all. A provided one is cleared first. */}
        {canEdit && !a.provided && !out && !a.work && (
          <Button size="xs" variant="ghost" className="ml-auto text-muted-foreground" disabled={pending && !busy(removeArtifactAction)} pending={busy(removeArtifactAction)} onClick={() => run(removeArtifactAction, {})}>
            Remove from list
          </Button>
        )}
      </span>
      {/* D-412: where the form stands, its one main button and More. */}
      {a.work && (
        <FormWork
          rfpId={rfpId}
          formId={a.id}
          name={a.name}
          work={a.work}
          people={people}
          reminder={reminder}
          canEdit={canEdit}
          provided={a.provided}
          more={canEdit ? [...acts, ...(!a.provided && !out ? [{ label: "Remove from list", onClick: () => run(removeArtifactAction, {}) }] : [])] : []}
        />
      )}
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground empty:hidden">{line}</span>
      {closing && out && (
        <span role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-table">
          <span className="min-w-0 text-pretty">{out.person} still has this form. Close {out.person.split(" ")[0]}&rsquo;s send?</span>
          <span className="flex gap-2">
            <Button size="xs" variant="outline" className="pointer-coarse:min-h-11" disabled={pending} onClick={() => (setClosing(null), run(closing.act, closing.fields, undefined, true))}>
              Close {out.person.split(" ")[0]}&rsquo;s send
            </Button>
            <Button size="xs" variant="ghost" className="pointer-coarse:min-h-11" disabled={pending} onClick={() => setClosing(null)}>
              Cancel
            </Button>
          </span>
        </span>
      )}
      {error && <FormError inline className="text-meta">{error}</FormError>}
      {/* D-412: a form on the work list shows where the RFP asks for it only when it has a citation. */}
      {(!a.work || a.citations.length > 0) && <CitationList refs={a.citations} />}
    </li>
  );
}

const fileWord = (kind: PersonnelState["kind"], n: number) => plural(n, kind === "resume" ? "Resume" : "Bio");

function staleNote(f: PersonnelFile, kind: PersonnelState["kind"]): string {
  return f.state === "left" ? `${f.person} has left TSI.` : `${f.person}'s ${kind} has a newer version.`;
}

/**
 * The people whose files could go in, those covering this RFP's subject areas first and
 * ticked. One checkbox per person; their newest file is the one attached.
 */
function PersonnelPicker({ team, pending, onAttach, onCancel }: { team: PersonnelState; pending: boolean; onAttach: (ids: string[]) => void; onCancel: () => void }) {
  const kept = new Set(team.attached.filter((f) => f.state === "current").map((f) => f.person));
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(team.proposals.filter((p) => (kept.size ? kept.has(p.person) : p.covers)).map((p) => p.content_item_id)),
  );
  const toggle = (id: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <span className="flex w-full flex-col gap-1.5">
      <span className="flex flex-col gap-1">
        {team.proposals.map((p) => (
          <label key={p.content_item_id} className="flex items-center gap-2 text-foreground">
            <input type="checkbox" className={`size-3.5 ${CHOICE_INPUT}`} checked={picked.has(p.content_item_id)} onChange={() => toggle(p.content_item_id)} />
            <span>{p.person}</span>
            {p.covers && <span className="text-muted-foreground">covers {p.covers}</span>}
          </label>
        ))}
      </span>
      <span className="flex items-center gap-2">
        <Button size="xs" variant="outline" disabled={picked.size === 0} pending={pending} onClick={() => onAttach([...picked])}>
          Attach {picked.size || ""} {fileWord(team.kind, picked.size || 2).toLowerCase()}
        </Button>
        <Button size="xs" variant="ghost" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
      </span>
    </span>
  );
}
