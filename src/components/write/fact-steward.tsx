"use client";

import { useRouter } from "next/navigation";
import { parseAsString, useQueryState } from "nuqs";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { changeFactValueAct, confirmFactAct, setFactDetailsAct, setFactOwnerAct, setFactWriterAct } from "@/app/rfps/[rfp_id]/drafting/registry/actions";
import { deleteFactAction, undoFactDeleteAction, undoFactValueAction } from "@/app/content/facts/actions";
import { useUndo } from "@/components/shell/undo";
import { SubmitButton } from "@/components/tsi/submit-button";
import { clearEvidenceCache } from "@/components/evidence/evidence-panel";
import { withAdmin } from "@/components/shell/admin-prompt";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FormField } from "@/components/tsi/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { FactEvidence } from "@/lib/evidence/load";
import { cycleChoices, cycleDays, cycleValue, everyWords } from "@/lib/facts/terms";
import { monthDayYear } from "@/lib/format/date";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { useZone } from "@/components/shell/zone";
import { Tip } from "@/components/tsi/tip";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { CheckedPick, ValidThroughPick } from "@/components/write/fact-keeping";
import { noNextCheck, VALID_THROUGH } from "@/lib/facts/next-check";
import { FactSectionPick } from "@/components/write/fact-section-tools";

type Result = { ok: boolean; message: string; admin?: true };

const LINK = cn(LINK_ALONE, "disabled:opacity-60");
const NOBODY = "__none";
/** D-539: the answers that state a fact, listed before "Show N more", so a figure many answers state stays short on a phone. */
const FIRST_STATING = 3;

/**
 * D-101. The fact drawer's stewardship: who keeps the fact true, when they last said it still
 * is, and the acts that keep it so. A fact added in the app also takes a new value here.
 */
export function FactSteward({ data }: { data: FactEvidence }) {
  const zone = useZone();
  const { steward, fact } = data;
  const [editing, setEditing] = useState<"owner" | "value" | "details" | null>(null);
  const cert = data.certification;
  const [allStating, setAllStating] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  const [, setEv] = useQueryState("ev", parseAsString);
  const done = () => {
    clearEvidenceCache();
    router.refresh();
  };
  // D-539: no confirm step. The fact goes at once and the toast offers Undo, which puts back all that went with it.
  const remove = () =>
    start(async () => {
      const r = await withAdmin(() => deleteFactAction(fact.fact_id))();
      if (!r.ok || !r.batch) return void toast.error(r.message);
      const batch = r.batch;
      offer({
        message: r.message,
        undo: async () => {
          const u = await withAdmin(() => undoFactDeleteAction(batch))();
          done();
          return u;
        },
      });
      // The panel showed the fact that is gone, so it closes.
      void setEv(null);
      done();
    });
  const run = (act: () => Promise<Result>, then?: () => void) =>
    start(async () => {
      const r = await withAdmin(act)();
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      then?.();
      clearEvidenceCache();
      router.refresh();
    });

  // D-574: a new value comes with Undo on its toast, as a delete does.
  const changeValue = (v: { value_text: string; where: string }) =>
    start(async () => {
      const r = (await withAdmin(() => changeFactValueAct({ fact_id: fact.fact_id, ...v }))()) as Result & { batch?: string };
      if (!r.ok) return void toast.error(r.message);
      setEditing(null);
      const batch = r.batch;
      if (batch)
        offer({
          message: r.message,
          undo: async () => {
            const u = await withAdmin(() => undoFactValueAction(batch))();
            done();
            return u;
          },
        });
      else toast(r.message);
      done();
    });

  const lastChange = data.last_change;

  const due = steward.due_at ? monthDayYear(steward.due_at, zone) : "Now";
  const overdue = steward.state === "due";

  return (
    <section aria-label="Who keeps this fact true" className="flex flex-col gap-3 border-t border-border pt-3">
      {editing === "owner" ? (
        <OwnerForm data={data} pending={pending} onCancel={() => setEditing(null)} onSave={(v) => run(() => setFactOwnerAct({ fact_id: fact.fact_id, ...v }), () => setEditing(null))} />
      ) : (
        <dl className="grid grid-cols-[108px_1fr] gap-x-3 gap-y-1.5 text-table">
          <dt className="text-muted-foreground">Writer</dt>
          <dd className="min-w-0">
            <WriterPick data={data} pending={pending} onPick={(writer_id) => run(() => setFactWriterAct(fact.fact_id, writer_id))} />
          </dd>
          <dt className="text-muted-foreground">Expert</dt>
          <dd className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className={cn(!steward.owner && "text-muted-foreground")}>{steward.owner?.name ?? "Not set"}</span>
            <button type="button" onClick={() => setEditing("owner")} className={LINK} aria-label="Change expert, backup and how often it is checked">
              Change
            </button>
          </dd>
          <dt className="text-muted-foreground">Backup</dt>
          <dd className={cn(!steward.backup && "text-tertiary")}>{steward.backup?.name ?? "None"}</dd>
          {/* D-637: the section it sits in on Library › Facts, shown once the team has made one */}
          {data.section && data.section.names.length > 0 && (
            <>
              <dt className="text-muted-foreground">Section</dt>
              <dd className="min-w-0">
                {data.can_edit === false ? data.section.current ?? "Other facts" : <FactSectionPick fact_id={fact.fact_id} label={fact.label} current={data.section.current} names={data.section.names} after={clearEvidenceCache} />}
              </dd>
            </>
          )}
          <dt className="text-muted-foreground">Checked</dt>
          {/* L-34: the row's Last checked picker, here too, so a past check can be recorded while the column is not drawn. */}
          <dd className="flex min-w-0 flex-wrap items-baseline gap-x-1">
            <CheckedPick factId={fact.fact_id} label={fact.label} steward={steward} canEdit={data.can_edit === true} />
            {steward.checked_at && steward.checked_by && <span className="text-muted-foreground">by {actorName(steward.checked_by)}</span>}
          </dd>
          <dt className="text-muted-foreground">{VALID_THROUGH}</dt>
          <dd className="min-w-0">
            <ValidThroughPick factId={fact.fact_id} label={fact.label} steward={steward} canEdit={data.can_edit === true} />
          </dd>
          <dt className="text-muted-foreground">Next check</dt>
          <dd className={cn(overdue && steward.owner && "font-semibold")}>
            {/* D-576: a fact on Never that was checked has no next check. */}
            {noNextCheck(steward) ? (
              <>
                Never
                {data.never_set && <span className="text-muted-foreground"> · set by {actorName(data.never_set.by)}, {monthDayYear(data.never_set.at, zone)}</span>}
              </>
            ) : overdue ? (steward.due_at ? `Due since ${due}` : "Due now") : due}
            {/* D-640: a valid-through day is the next check; the cycle waits until the day is cleared. */}
            {steward.review_every_days !== null && !steward.valid_through && <span className="text-muted-foreground"> · {everyWords(steward.review_every_days).toLowerCase()}</span>}
          </dd>
        </dl>
      )}

      {editing === "details" ? (
        <DetailsForm
          label={fact.label}
          unit={fact.unit ?? ""}
          pending={pending}
          onCancel={() => setEditing(null)}
          onSave={(v) => run(() => setFactDetailsAct({ fact_id: fact.fact_id, ...v }), () => setEditing(null))}
        />
      ) : editing === "value" ? (
        <ValueForm value={fact.value_text} source={fact.note ?? ""} pending={pending} onCancel={() => setEditing(null)} onSave={changeValue} />
      ) : (
        editing === null && (
          <div className="flex flex-wrap items-center gap-2">
            {/* D-640: a fact past its valid-through day stays due until the day changes, so Confirm is hidden there. */}
            {!(overdue && steward.valid_through) && (
              <Tip text={"Say the value above is still true today"}><Button size="sm" variant={overdue ? "default" : "outline"} disabled={pending} onClick={() => run(() => confirmFactAct(fact.fact_id))}>
                Confirm still true
              </Button></Tip>
            )}
            {/* D-602: a certification changes in its set, under "By set" above (TSI U.S. too), never as free words. */}
            {!data.standard && (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => setEditing("value")}>
                Change value
              </Button>
            )}
            {/* D-213: the name and unit change on any fact; a KB re-import keeps them. A certification's name is its standard's. */}
            {!cert && !data.standard && (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => setEditing("details")}>
                Rename or change unit
              </Button>
            )}
          </div>
        )
      )}
      {/* D-553, Design MUST 5: the last change keeps its Undo after the toast has gone. */}
      {editing === null && cert && lastChange && (
        <p className="text-meta text-muted-foreground">
          Changed by {actorName(lastChange.by)}, {monthDayYear(lastChange.at, zone)}. It read: {lastChange.from}{" "}
          <button type="button" disabled={pending} className={LINK} onClick={() => run(() => undoFactValueAction(lastChange.batch))}>
            Undo
          </button>
        </p>
      )}
      {/* D-553: what the compliance check does once this certification is gone, said before Delete, not after. */}
      {editing === null && !data.delete.refused && data.check_after && <p className="text-meta text-muted-foreground">{data.check_after}</p>}
      {/* D-539: a fact that cannot go shows why, never a dead button. D-574: answers that state it never stop it; they are flagged. */}
      {editing === null &&
        (data.delete.refused ? (
          <p className="text-meta text-muted-foreground">{data.delete.refused}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {/* Design (D-574): what the answers say comes first, so nothing blue sits under the delete. */}
            {data.delete.stated && <p className="text-meta text-muted-foreground">{data.delete.stated}</p>}
            {data.delete.answers.length > 0 && (
              <ul aria-label="Library answers that state this fact" className="flex flex-col gap-1">
                {(allStating ? data.delete.answers : data.delete.answers.slice(0, FIRST_STATING)).map((a) => (
                  <li key={a.id} className="min-w-0">
                    <TextLink href={`/content/${a.id}`} className="line-clamp-2 text-table">
                      {a.title}
                    </TextLink>
                  </li>
                ))}
              </ul>
            )}
            {!allStating && data.delete.answers.length > FIRST_STATING && (
              <button type="button" onClick={() => setAllStating(true)} className={cn(LINK, "self-start text-table")}>
                Show {data.delete.answers.length - FIRST_STATING} more
              </button>
            )}
            <button type="button" onClick={remove} disabled={pending} className={cn(LINK, "self-start text-table pointer-coarse:min-h-11", data.delete.stated && "mt-2")}>
              Delete fact
            </button>
            {data.delete.stated && <p className="text-meta text-muted-foreground">If you delete it, Signet no longer checks it in those answers. Their words stay as they are.</p>}
          </div>
        ))}
    </section>
  );
}

function OwnerForm({ data, pending, onSave, onCancel }: { data: FactEvidence; pending: boolean; onSave: (v: { owner_id: string | null; backup_id: string | null; review_every_days: number | null }) => void; onCancel: () => void }) {
  const [owner, setOwner] = useState(data.steward.owner?.person_id ?? "");
  const [backup, setBackup] = useState(data.steward.backup?.person_id ?? NOBODY);
  const [every, setEvery] = useState(cycleValue(data.steward.review_every_days));
  const people = data.people.map((p) => ({ value: p.person_id, label: p.name }));
  const choices = cycleChoices(data.steward.review_every_days);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ owner_id: owner || null, backup_id: backup === NOBODY ? null : backup, review_every_days: cycleDays(every) ?? data.steward.review_every_days });
      }}
    >
      <FormField label="Expert" hint="Gives the value and signs it off. The writer keeps it up to date.">
        <ChoiceSelect value={owner} onValueChange={setOwner} options={people} placeholder="Choose a person" />
      </FormField>
      <FormField label="Backup">
        <ChoiceSelect value={backup} onValueChange={setBackup} options={[{ value: NOBODY, label: "None" }, ...people.filter((p) => p.value !== owner)]} />
      </FormField>
      <FormField label="Check it">
        <ChoiceSelect value={every} onValueChange={setEvery} options={choices} />
      </FormField>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending || !owner}>
          Save expert
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** D-579: the source is optional; the same value with other words changes only where it comes from. */
function ValueForm({ value, source, pending, onSave, onCancel }: { value: string; source: string; pending: boolean; onSave: (v: { value_text: string; where: string }) => void; onCancel: () => void }) {
  const [next, setNext] = useState(value);
  const [where, setWhere] = useState("");
  // The same value saves only with new source words; it never clears a source.
  const same = next.trim() === value && (!where.trim() || where.trim() === source.trim());
  // Design: the act never looks disabled; pressing with nothing to save says what, under the button.
  const missing = !next.trim() ? "Give the new value." : same ? "Change the value or the source to save." : null;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending || missing) return;
        onSave({ value_text: next, where });
      }}
    >
      <FormField label="New value" hint="Every library answer that states this fact is read again against it.">
        <Input value={next} onChange={(e) => setNext(e.target.value)} className="tabular-nums" autoFocus />
      </FormField>
      <FormField label="Where it comes from" optional hint="A document or a person.">
        <Input value={where} onChange={(e) => setWhere(e.target.value)} />
      </FormField>
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton missing={missing} pending={pending} keys={null} primary={false} className="h-7 gap-1" hintClassName="order-last basis-full">
          Save value
        </SubmitButton>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** D-213. The fact's name and unit. The number check reads a figure against the fact only in its unit. */
function DetailsForm({ label, unit, pending, onSave, onCancel }: { label: string; unit: string; pending: boolean; onSave: (v: { label?: string; unit?: string | null }) => void; onCancel: () => void }) {
  const [name, setName] = useState(label);
  const [per, setPer] = useState(unit);
  const v = {
    ...(name.trim() !== label ? { label: name.trim() } : {}),
    ...(per.trim() !== unit ? { unit: per.trim() || null } : {}),
  };
  const missing = !name.trim() ? "Give the fact a name." : Object.keys(v).length ? null : "Change something to save.";
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending || missing) return;
        onSave(v);
      }}
    >
      <FormField label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </FormField>
      <FormField label="Unit" hint="As figures are written with it: USD, %, employees. Empty for none.">
        <Input value={per} onChange={(e) => setPer(e.target.value)} className="max-w-48" />
      </FormField>
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton missing={missing} pending={pending} keys={null} primary={false} className="h-7 gap-1" hintClassName="order-last basis-full">
          Save
        </SubmitButton>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** D-554. The fact's writer, picked in place: anyone signed in may change it, with Undo on the record. */
function WriterPick({ data, pending, onPick }: { data: FactEvidence; pending: boolean; onPick: (writer_id: string | null) => void }) {
  const { steward, people } = data;
  const known = !steward.writer || people.some((p) => p.person_id === steward.writer!.person_id);
  const options = [
    ...(steward.writer ? [{ value: NOBODY, label: "No writer" }] : []),
    ...(!known ? [{ value: steward.writer!.person_id, label: steward.writer!.name }] : []),
    ...people.map((p) => ({ value: p.person_id, label: p.name })),
  ];
  return (
    <ChoiceSelect
      aria-label={`Writer of ${data.fact.label}`}
      value={steward.writer?.person_id ?? ""}
      placeholder="Not set"
      options={options}
      onValueChange={(v) => !pending && onPick(v === NOBODY ? null : v)}
      className={cn("h-7 w-fit max-w-full", !steward.writer && "text-muted-foreground", pending && "opacity-60")}
    />
  );
}
