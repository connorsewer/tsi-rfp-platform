"use client";

import { Optional } from "@/components/tsi/form-field";
import { FitLine } from "@/components/radar/fit-line";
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
import { ADD_TO_RFP_OUTCOME, CLOSING_HELP, CLOSING_OUTCOMES, CONVERT_OUTCOME, INTAKE_DECISIONS, NEW_PERSON, ROUTED_OUTCOME } from "@/lib/intake/outcomes";
import { RFP_LINES, splitSuggestedLine } from "@/lib/rfp/entity";
import { RFX_TYPE_OPTIONS } from "@/lib/rfp/rfx-type";
import { SuggestedTag } from "@/components/tsi/suggested-tag";
import { firstName } from "@/lib/text/first-name";
import { DatePicker } from "@/components/tsi/date-picker";
import { TextLink } from "@/components/tsi/text-link";


export interface IntakeDecisionActions {
  review: (formData: FormData) => Promise<ActionResult>;
  convert: (formData: FormData) => Promise<ActionResult>;
  addToRfp: (formData: FormData) => Promise<ActionResult>;
  /** Someone not listed goes on People first (a super admin's), then the item routes to them. */
  addRoutePerson: (name: string, email: string) => Promise<{ ok: boolean; error?: string; person_id?: string }>;
}

/**
 * One intake decision, the same on Today and on the Intake page. Six outcomes in one
 * list; Convert asks for the record's fields, Add to an RFP asks which one (the RFP an addendum
 * names is preselected there, and the outcome carries the dashed "suggested" mark). Nothing
 * else is preselected: the person picks. Convert opens as the RFP intake drafted,
 * each field it read carrying the same mark, for the person to keep or edit before Create.
 */
export function useIntakeDecision(item: IntakeDecisionItem | null) {
  const [outcome, setOutcome] = useState("");
  const [reason, setReason] = useState("");
  const [name, setName] = useState(item?.convert.rfp_name ?? "");
  const [issuer, setIssuer] = useState(item?.convert.issuer_name ?? "");
  const [shortName, setShortName] = useState("");
  const [solicitation, setSolicitation] = useState(item?.convert.solicitation_number ?? "");
  const [rfxType, setRfxType] = useState(item?.convert.rfx_type ?? "");
  const [due, setDue] = useState(item?.convert.due ?? "");
  const [lob, setLob] = useState(splitSuggestedLine(item?.suggestedLob).lob || (item?.lineBeside ?? ""));
  const [entity, setEntity] = useState<string>(splitSuggestedLine(item?.suggestedLob).entity);
  const [rfp, setRfp] = useState(item?.addendumFor?.rfp_id ?? item?.noticeFor?.rfp_id ?? "");
  const [owner, setOwner] = useState("");
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");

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
            : null
      : adding
        ? !rfp
          ? "Pick the RFP"
          : null
        : routing && !owner
          ? "Pick who it goes to"
          : routing && owner === NEW_PERSON && !newName.trim()
            ? "Name the person"
          : closing && !reason.trim()
            ? "Say why it's closed"
            : null;

  function reset(next: IntakeDecisionItem | null) {
    setOutcome("");
    setReason("");
    setName(next?.convert.rfp_name ?? "");
    setIssuer(next?.convert.issuer_name ?? "");
    setShortName("");
    setSolicitation(next?.convert.solicitation_number ?? "");
    setRfxType(next?.convert.rfx_type ?? "");
    setDue(next?.convert.due ?? "");
    const split = splitSuggestedLine(next?.suggestedLob);
    setLob(split.lob || (next?.lineBeside ?? ""));
    setEntity(split.entity);
    setRfp(next?.addendumFor?.rfp_id ?? next?.noticeFor?.rfp_id ?? "");
    setOwner("");
    setNewName("");
    setNewEmail("");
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
      fd.set("client_short_name", shortName.trim());
      fd.set("solicitation_number", solicitation.trim());
      fd.set("line_of_business", lob);
      fd.set("entity", entity);
      fd.set("rfx_type", rfxType);
      fd.set("due", due);
      return () => actions.convert(fd);
    }
    if (adding) {
      fd.set("rfp_id", rfp);
      return () => actions.addToRfp(fd);
    }
    fd.set("review_outcome", outcome);
    if (routing) fd.set("routed_to", owner);
    if (routing && owner === NEW_PERSON) {
      const [who, email] = [newName.trim(), newEmail.trim()];
      return async () => {
        const added = await actions.addRoutePerson(who, email);
        if (!added.ok || !added.person_id) return { ok: false, error: added.error };
        fd.set("routed_to", added.person_id);
        return actions.review(fd);
      };
    }
    return () => actions.review(fd);
  }

  const snapshot = () => ({ outcome, reason, name, issuer, shortName, solicitation, rfxType, due, lob, entity, rfp, owner, newName, newEmail });
  function restore(v: ReturnType<typeof snapshot>) {
    setOutcome(v.outcome);
    setReason(v.reason);
    setName(v.name);
    setIssuer(v.issuer);
    setShortName(v.shortName);
    setSolicitation(v.solicitation);
    setRfxType(v.rfxType);
    setDue(v.due);
    setLob(v.lob);
    setEntity(v.entity);
    setRfp(v.rfp);
    setOwner(v.owner);
    setNewName(v.newName);
    setNewEmail(v.newEmail);
  }

  const outcomeLabel = INTAKE_DECISIONS.find((o) => o.value === outcome)?.label ?? "";
  return { outcome, setOutcome, reason, setReason, name, setName, issuer, setIssuer, shortName, setShortName, solicitation, setSolicitation, rfxType, setRfxType, due, setDue, lob, setLob, entity, setEntity, rfp, setRfp, owner, setOwner, newName, setNewName, newEmail, setNewEmail, converting, adding, closing, routing, missing, reset, submit, prepare, snapshot, restore, outcomeLabel };
}

export type IntakeDecisionState = ReturnType<typeof useIntakeDecision>;

export function IntakeDecisionFields({
  id,
  state: d,
  item,
  rfps,
  people,
  canAddPeople = false,
}: {
  id: string;
  state: IntakeDecisionState;
  item: IntakeDecisionItem;
  rfps: RfpChoice[];
  people: PersonChoice[];
  /** D-176: a super admin can route to someone not on People yet. */
  canAddPeople?: boolean;
}) {
  const tag = (on: boolean) => on && <SuggestedTag />;
  return (
    <>
      <fieldset>
        <legend className={LEGEND}>Outcome</legend>
        <FitLine fit={item.fit} className="-mt-0.5 mb-2" />
        <div className="grid gap-1.5 @xl:grid-cols-2">
          {INTAKE_DECISIONS.map((o) => (
            <label key={o.value} className={choiceClass(d.outcome === o.value)}>
              <input type="radio" name={`${id}-outcome`} value={o.value} checked={d.outcome === o.value} onChange={() => d.setOutcome(o.value)} className={RADIO} />
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {tag(o.value === item.suggestedOutcome)}
            </label>
          ))}
        </div>
        {CLOSING_HELP[d.outcome] && <p className={`${HELP} mt-1.5`}>{CLOSING_HELP[d.outcome]}</p>}
        {item.addendumFor && (
          <p className={`${HELP} mt-1.5`}>
            Reads as an addendum to <span className="text-foreground">{item.addendumFor.rfp_name}</span>. {item.addendumFor.why}
          </p>
        )}
        {item.noticeFor && (
          <p className={`${HELP} mt-1.5`}>
            Reads as the award or regret notice for <span className="text-foreground">{item.noticeFor.rfp_name}</span>. {item.noticeFor.why}{" "}
            <TextLink inline href={`/rfps/${item.noticeFor.rfp_id}/submission/debrief?notice=${item.id}`}>
              Read it in Debrief
            </TextLink>
          </p>
        )}
      </fieldset>

      {d.adding && (
        <label className="flex flex-col gap-1.5">
          <span className={`${FIELD_LABEL} flex items-center gap-2`}>RFP {tag(!!d.rfp && d.rfp === (item.addendumFor ?? item.noticeFor)?.rfp_id)}</span>
          <ChoiceSelect value={d.rfp} onValueChange={d.setRfp} options={rfps.map((r) => ({ value: r.rfp_id, label: r.rfp_name }))} />
          <span className={HELP}>{item.noticeFor && d.rfp === item.noticeFor.rfp_id ? "The notice joins that RFP\u2019s files. Debrief reads it into the outcome." : "The files join that RFP\u2019s package, where the addenda check reads them."}</span>
        </label>
      )}

      {d.routing && (
        <label className="flex flex-col gap-1.5">
          <span className={FIELD_LABEL}>Who it goes to</span>
          <ChoiceSelect
            value={d.owner}
            onValueChange={d.setOwner}
            placeholder="Choose a person"
            options={[
              ...people.map((p) => ({
                value: p.person_id,
                label: (
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate">{p.name}</span>
                    {p.hint && <span className="truncate text-meta text-muted-foreground">{p.hint}</span>}
                  </span>
                ),
              })),
              ...(canAddPeople ? [{ value: NEW_PERSON, label: <span className="text-muted-foreground">Someone not listed</span> }] : []),
            ]}
          />
          <span className={HELP}>{d.owner === NEW_PERSON ? "They go on People with this name and email, with no sign-in. You get a link and a note to send them." : routeHelp(people.find((p) => p.person_id === d.owner))}</span>
        </label>
      )}
      {d.routing && d.owner === NEW_PERSON && (
        <div className="grid gap-3 @md:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className={FIELD_LABEL}>Name</span>
            <Input value={d.newName} onChange={(e) => d.setNewName(e.target.value)} autoComplete="off" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={`${FIELD_LABEL} flex items-center gap-1`}>
              Email <Optional />
            </span>
            <Input type="email" value={d.newEmail} onChange={(e) => d.setNewEmail(e.target.value)} autoComplete="off" />
          </label>
        </div>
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
            <span className={`${FIELD_LABEL} flex items-center gap-2`}>
              Client short name <Optional />
            </span>
            <Input value={d.shortName} onChange={(e) => d.setShortName(e.target.value)} autoComplete="off" placeholder="FAU" />
            <span className={HELP}>Drafts use it where &ldquo;the client&rdquo; would repeat.</span>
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
            <span className={`${FIELD_LABEL} flex items-center gap-2`}>RFP type {tag(!!d.rfxType && d.rfxType === item.convert.rfx_type)}</span>
            <ChoiceSelect value={d.rfxType} onValueChange={d.setRfxType} placeholder="Not known yet" options={RFX_TYPE_OPTIONS} />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={`${FIELD_LABEL} flex items-center gap-2`}>
              Solicitation number <Optional /> {tag(!!d.solicitation && d.solicitation === item.convert.solicitation_number)}
            </span>
            <Input value={d.solicitation} onChange={(e) => d.setSolicitation(e.target.value)} className="font-mono" autoComplete="off" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={`${FIELD_LABEL} flex items-center gap-2`}>
              Due date <Optional /> {tag(!!d.due && d.due === item.convert.due)}
            </span>
            <DatePicker value={d.due} onChange={d.setDue} className="w-full" />
            {item.convert.due_said && d.due === item.convert.due && <span className={HELP}>From &ldquo;{item.convert.due_said}&rdquo;. Extraction sets the exact time from the package.</span>}
          </label>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-reason`} className={FIELD_LABEL}>
          {d.converting ? "Note" : "Reason"} {!d.closing && <Optional />}
        </label>
        <p className={HELP}>{d.converting ? "Goes on the audit trail with the new RFP." : d.closing ? "Required when you close an item." : "Kept on the record with your name."}</p>
        <Textarea
          id={`${id}-reason`}
          value={d.reason}
          onChange={(e) => d.setReason(e.target.value)}
          rows={2}
          className="min-h-14"
          placeholder={d.converting ? "Anything the team should know" : d.closing ? "Why this isn't worth tracking" : "Anything the next person should know"}
        />
      </div>
    </>
  );
}

/** D-175/D-176: where a routed item goes, said before it goes. Everyone gets a link and a note; a sign-in adds Today. */
function routeHelp(p: PersonChoice | undefined): string {
  if (!p) return "You get a link and a note to send them. Their answer comes back to your Today.";
  const first = firstName(p.name);
  const send = `You get a link and a note to send ${first}`;
  switch (p.reach) {
    case "decides":
      return `${send}, and it goes on ${first}\u2019s Today.`;
    case "invited":
      return `${send}. It shows on their Today too once they accept their invite.`;
    case "views":
    case "none":
      return `${send}. They answer from the link, with no sign-in.`;
  }
}
