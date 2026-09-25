"use client";

import { KbdHint } from "@/components/tsi/kbd-hint";
import { Optional } from "@/components/tsi/form-field";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { useState } from "react";
import { label } from "@/components/rfp/labels";
import { FIELD_LABEL, HELP, LEGEND, RADIO, choiceClass } from "@/components/tsi/human-act";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ActionResult } from "@/app/intake/actions";
import { ENTITY } from "@/lib/domain/enums";
import type { RfpChoice } from "@/lib/intake/addenda";
import type { IntakeDecisionItem, PersonChoice } from "@/lib/intake/intake-view";
import { ADD_TO_RFP_OUTCOME, CLOSING_HELP, CLOSING_OUTCOMES, CONVERT_OUTCOME, INTAKE_DECISIONS, ROUTED_OUTCOME } from "@/lib/intake/outcomes";
import { RFP_LINES, splitSuggestedLine } from "@/lib/rfp/entity";

const SUGGESTED = "inline-flex h-[18px] items-center rounded-xs border border-dashed border-border-strong bg-surface px-1 text-label-xs font-normal whitespace-nowrap text-muted-foreground";

export interface IntakeDecisionActions {
  review: (formData: FormData) => Promise<ActionResult>;
  convert: (formData: FormData) => Promise<ActionResult>;
  addToRfp: (formData: FormData) => Promise<ActionResult>;
}

/**
 * Audit I-02: one intake decision, the same on Today and on the Intake page. Six outcomes in one
 * list; Convert asks for the record's fields, Add to an RFP asks which one (the RFP an addendum
 * names is preselected there, and the outcome carries the dashed "suggested" mark). Nothing
 * else is preselected: the person picks.
 */
export function useIntakeDecision(item: IntakeDecisionItem | null) {
  const [outcome, setOutcome] = useState("");
  const [reason, setReason] = useState("");
  const [name, setName] = useState(item?.convert.rfp_name ?? "");
  const [issuer, setIssuer] = useState(item?.convert.issuer_name ?? "");
  const [solicitation, setSolicitation] = useState("");
  const [lob, setLob] = useState(splitSuggestedLine(item?.suggestedLob).lob || (item?.lineBeside ?? ""));
  const [entity, setEntity] = useState<string>(splitSuggestedLine(item?.suggestedLob).entity);
  const [rfp, setRfp] = useState(item?.addendumFor?.rfp_id ?? "");
  const [owner, setOwner] = useState("");

  const converting = outcome === CONVERT_OUTCOME;
  const adding = outcome === ADD_TO_RFP_OUTCOME;
  const closing = CLOSING_OUTCOMES.includes(outcome);
  const routing = outcome === ROUTED_OUTCOME;
  const missing = !outcome
    ? "Choose an outcome"
    : converting
      ? !name.trim()
        ? "Name the RFP"
        : !issuer.trim()
          ? "Name the issuer"
          : !lob
            ? "Pick a line of business"
            : !reason.trim()
              ? "Say why this needs a record"
              : null
      : adding
        ? !rfp
          ? "Pick the RFP"
          : null
        : routing && !owner
          ? "Pick who it goes to"
          : closing && !reason.trim()
            ? "Say why it's closed"
            : null;

  /** Back to a blank decision for another item. */
  function reset(next: IntakeDecisionItem | null) {
    setOutcome("");
    setReason("");
    setName(next?.convert.rfp_name ?? "");
    setIssuer(next?.convert.issuer_name ?? "");
    setSolicitation("");
    const split = splitSuggestedLine(next?.suggestedLob);
    setLob(split.lob || (next?.lineBeside ?? ""));
    setEntity(split.entity);
    setRfp(next?.addendumFor?.rfp_id ?? "");
    setOwner("");
  }

  /** Posts to the action the outcome needs, under the field names each action reads. */
  function submit(actions: IntakeDecisionActions, intake_event_id: string): Promise<ActionResult> {
    return prepare(actions, intake_event_id)();
  }

  /** The same post, with the fields read now, to send later (D-100: held for Undo). */
  function prepare(actions: IntakeDecisionActions, intake_event_id: string): () => Promise<ActionResult> {
    const fd = new FormData();
    fd.set("intake_event_id", intake_event_id);
    fd.set("reason", reason.trim());
    if (converting) {
      fd.set("rfp_name", name.trim());
      fd.set("issuer_name", issuer.trim());
      fd.set("solicitation_number", solicitation.trim());
      fd.set("line_of_business", lob);
      fd.set("entity", entity);
      return () => actions.convert(fd);
    }
    if (adding) {
      fd.set("rfp_id", rfp);
      return () => actions.addToRfp(fd);
    }
    fd.set("review_outcome", outcome);
    if (routing) fd.set("routed_to", owner);
    return () => actions.review(fd);
  }

  const snapshot = () => ({ outcome, reason, name, issuer, solicitation, lob, entity, rfp, owner });
  function restore(v: ReturnType<typeof snapshot>) {
    setOutcome(v.outcome);
    setReason(v.reason);
    setName(v.name);
    setIssuer(v.issuer);
    setSolicitation(v.solicitation);
    setLob(v.lob);
    setEntity(v.entity);
    setRfp(v.rfp);
    setOwner(v.owner);
  }

  const outcomeLabel = INTAKE_DECISIONS.find((o) => o.value === outcome)?.label ?? "";
  return { outcome, setOutcome, reason, setReason, name, setName, issuer, setIssuer, solicitation, setSolicitation, lob, setLob, entity, setEntity, rfp, setRfp, owner, setOwner, converting, adding, closing, routing, missing, reset, submit, prepare, snapshot, restore, outcomeLabel };
}

export type IntakeDecisionState = ReturnType<typeof useIntakeDecision>;

export function IntakeDecisionFields({
  id,
  state: d,
  item,
  rfps,
  people,
  keys = false,
}: {
  id: string;
  state: IntakeDecisionState;
  item: IntakeDecisionItem;
  rfps: RfpChoice[];
  people: PersonChoice[];
  keys?: boolean;
}) {
  const tag = (on: boolean) => on && <span className={SUGGESTED}>suggested</span>;
  return (
    <>
      <fieldset>
        <legend className={LEGEND}>Outcome</legend>
        <div className="grid gap-1.5 @xl:grid-cols-2">
          {INTAKE_DECISIONS.map((o, i) => (
            <label key={o.value} className={choiceClass(d.outcome === o.value)}>
              <input type="radio" name={`${id}-outcome`} value={o.value} checked={d.outcome === o.value} onChange={() => d.setOutcome(o.value)} className={RADIO} />
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {tag(o.value === item.suggestedOutcome)}
              {keys && <KbdHint>{String(i + 1)}</KbdHint>}
            </label>
          ))}
        </div>
        {CLOSING_HELP[d.outcome] && <p className={`${HELP} mt-1.5`}>{CLOSING_HELP[d.outcome]}</p>}
        {item.addendumFor && (
          <p className={`${HELP} mt-1.5`}>
            Reads as an addendum to <span className="text-foreground">{item.addendumFor.rfp_name}</span>. {item.addendumFor.why}
          </p>
        )}
      </fieldset>

      {d.adding && (
        <label className="flex flex-col gap-1.5">
          <span className={`${FIELD_LABEL} flex items-center gap-2`}>RFP {tag(!!d.rfp && d.rfp === item.addendumFor?.rfp_id)}</span>
          <ChoiceSelect value={d.rfp} onValueChange={d.setRfp} options={rfps.map((r) => ({ value: r.rfp_id, label: r.rfp_name }))} />
          <span className={HELP}>The files join that RFP&rsquo;s package, where the addenda check reads them.</span>
        </label>
      )}

      {d.routing && (
        <label className="flex flex-col gap-1.5">
          <span className={FIELD_LABEL}>Who it goes to</span>
          <ChoiceSelect
            value={d.owner}
            onValueChange={d.setOwner}
            placeholder="Choose a person"
            options={people.map((p) => ({
              value: p.person_id,
              label: (
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="truncate">{p.name}</span>
                  {p.hint && <span className="truncate text-meta text-muted-foreground">{p.hint}</span>}
                </span>
              ),
            }))}
          />
          <span className={HELP}>Their name goes on the record, so the queue shows who has it.</span>
        </label>
      )}

      {d.converting && (
        <div className="grid gap-3 @xl:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className={`${FIELD_LABEL} flex items-center gap-2`}>RFP name {tag(!!d.name && d.name === item.convert.rfp_name)}</span>
            <Input value={d.name} onChange={(e) => d.setName(e.target.value)} autoComplete="off" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={`${FIELD_LABEL} flex items-center gap-2`}>Issuer {tag(!!d.issuer && d.issuer === item.convert.issuer_name)}</span>
            <Input value={d.issuer} onChange={(e) => d.setIssuer(e.target.value)} autoComplete="off" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={`${FIELD_LABEL} flex items-center gap-2`}>Line of business {tag(!!d.lob && (d.lob === item.suggestedLob || d.lob === item.lineBeside))}</span>
            <ChoiceSelect value={d.lob} onValueChange={d.setLob} options={RFP_LINES.map((l) => ({ value: l, label: label(l) }))} />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={FIELD_LABEL}>Entity</span>
            <ChoiceSelect value={d.entity} onValueChange={d.setEntity} options={ENTITY.map((x) => ({ value: x, label: label(x) }))} />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={FIELD_LABEL}>
              Solicitation number <Optional />
            </span>
            <Input value={d.solicitation} onChange={(e) => d.setSolicitation(e.target.value)} className="font-mono" autoComplete="off" />
          </label>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-reason`} className={FIELD_LABEL}>
          {d.converting ? "Why this needs a record" : "Reason"} {!d.converting && !d.closing && <Optional />}
        </label>
        <p className={HELP}>{d.converting ? "Goes on the audit trail with the new RFP." : d.closing ? "Required when you close an item." : "Kept on the record with your name."}</p>
        <Textarea
          id={`${id}-reason`}
          value={d.reason}
          onChange={(e) => d.setReason(e.target.value)}
          rows={2}
          className="min-h-14"
          placeholder={d.converting ? "Inside ARM's footprint and the questions deadline is next week" : d.closing ? "Why this isn't worth tracking" : "Anything the next person should know"}
        />
      </div>
    </>
  );
}
