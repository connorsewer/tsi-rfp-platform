"use client";

import { KbdHint } from "@/components/tsi/kbd-hint";
import { Optional } from "@/components/tsi/form-field";
import { useId, useState } from "react";
import { label } from "@/components/rfp/labels";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { Textarea } from "@/components/ui/textarea";
import { PURSUIT_DECISION } from "@/lib/domain/enums";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { ActFooter, FIELD_LABEL, HELP, LEGEND, RADIO, choiceClass, submitOnModEnter, typingInField, useActSubmit, CHOICE_INPUT } from "@/components/tsi/human-act";
import { SuggestedTag } from "@/components/tsi/suggested-tag";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

/**
 * The vault's three decision lanes, mapped to `decision_source`. `committee_decision`
 * stays in the enum for older rows but isn't offered: the vault names three lanes.
 */
export const LANES = [
  { value: "standard_owner_decision", label: "Decision owner", help: "The decision owner decides." },
  { value: "owner_pre_decided", label: "Owner decided earlier", help: "The owner already decided; you record it." },
  { value: "executive_override", label: "Executive override", help: "An executive decides over the lane." },
] as const;

/** A5-07: the submit button names the outcome picked. */
const ACT_WORDS: Record<string, string> = {
  pursue: "Record pursue",
  conditional_pursue: "Record pursue with conditions",
  no_pursue: "Record no pursue",
  needs_diligence: "Record needs more diligence",
  park_pending_information: "Record park",
};

/** The CRM's "Reason for Pass" values (Zoho's RFP module, Connor's export 2026-09-23). */
const PASS_REASONS = ["Financially Inviable", "Services Not Offered", "RFP Requirement - TSI Can't Meet"] as const;

export interface PersonOption {
  id: string;
  name: string;
  title?: string | null;
}

/**
 * decide.md "Record the pursue decision", in the HumanActForm shape. Nothing is
 * preselected (DESIGN.md "Don't preselect the human choice"): the recommendation is a
 * dashed "suggested" mark beside its option. Audit D-05: one reason field; when the pick
 * differs from the suggestion it asks for that too and is recorded as the override reason.
 * The next action is prefilled from the decision until the person edits it. The only path
 * to a `bid_decisions` row.
 */
export function DecisionForm({
  rfpId,
  actorId,
  actorName = "Nikki Parker",
  systemRecommendation,
  decisionPackageId,
  executives = [],
  evidence = [],
  nextActions = {},
  submit,
  actLabel,
  decisions = PURSUIT_DECISION,
  formId = "pursue-form",
}: {
  rfpId: string;
  actorId: string;
  actorName?: string;
  /** Null with no decision package (a no-pursue recorded before one, A5-07). */
  systemRecommendation: string | null;
  decisionPackageId: string | null;
  /** Who can make an executive override. */
  executives?: PersonOption[];
  /** Sections 3 to 8, offered as "Evidence considered". */
  evidence?: Array<{ value: string; label: string }>;
  /** What happens after each decision, prefilled into Next action. */
  nextActions?: Partial<Record<string, string>>;
  submit: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
  /** D-091: "Record revised decision" when a super admin revises one. */
  actLabel?: string;
  /** The decisions offered; only no-pursue before a package exists (A5-07). */
  decisions?: readonly string[];
  /** The id D jumps to on the decision page; null on Ask's card, so the page's own form keeps it. */
  formId?: string | null;
}) {
  const [lane, setLane] = useState("");
  const [decision, setDecision] = useState("");
  const [executive, setExecutive] = useState("");
  const [rationale, setRationale] = useState("");
  const [passReason, setPassReason] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [nextEdited, setNextEdited] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const { pending, run } = useActSubmit(rfpId, submit, () => {
    setDecision("");
    setRationale("");
    setNextAction("");
    setNextEdited(false);
  }, {
    snapshot: () => ({ lane, decision, executive, rationale, passReason, nextAction, nextEdited }),
    restore: (d) => {
      setLane(d.lane);
      setDecision(d.decision);
      setExecutive(d.executive);
      setRationale(d.rationale);
      setPassReason(d.passReason);
      setNextAction(d.nextAction);
      setNextEdited(d.nextEdited);
    },
  });

  const choose = (d: string) => {
    setDecision(d);
    if (!nextEdited) setNextAction(nextActions[d] ?? "");
  };

  const exec = lane === "executive_override";
  const differs = decision !== "" && systemRecommendation !== null && decision !== systemRecommendation;
  const missing = !decision
    ? "Choose a decision."
    : !lane
      ? "Choose who decided."
      : exec && !executive
        ? "Name the executive."
        : !rationale.trim()
          ? differs
            ? "Say why, and why it differs from the suggestion."
            : "Say why."
          : null;

  return (
    <form
      id={formId ?? undefined}
      className="@container flex flex-col gap-4"
      onKeyDown={(e) => {
        if (submitOnModEnter(e) || typingInField(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
        const n = /^Digit([1-5])$/.exec(e.code)?.[1];
        if (!n) return;
        if (e.shiftKey) {
          const l = LANES[Number(n) - 1];
          if (l) {
            e.preventDefault();
            setLane(l.value);
          }
          return;
        }
        const d = decisions[Number(n) - 1];
        if (!d) return;
        e.preventDefault();
        choose(d);
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData(e.currentTarget);
        fd.set("decision_source", lane);
        fd.set("decision", decision);
        fd.set("decision_owner_id", exec ? executive : actorId);
        // "Add detail" may stay closed: an empty next action takes the decision's usual next step.
        if (!nextAction.trim()) fd.set("next_action", nextActions[decision] ?? label(decision));
        if (decision === "no_pursue" && passReason) fd.set("rationale", `Reason for pass: ${passReason}. ${rationale.trim()}`);
        // One reason field: when the pick differs from the suggestion, the rationale is the override reason too.
        if (differs) fd.set("override_reason", String(fd.get("rationale") ?? "").trim());
        run(fd, setError);
      }}
    >
      <input type="hidden" name="decision_package_id" value={decisionPackageId ?? ""} />

      {/* P3 (beauty pass): the decision first, then who made it. */}
      <fieldset>
        <legend className={LEGEND}>Decision</legend>
        <div className="grid gap-1.5 @md:grid-cols-2">
          {decisions.map((d, i) => (
            <label key={d} className={choiceClass(decision === d)}>
              <input type="radio" name="decision_choice" value={d} checked={decision === d} onChange={() => choose(d)} className={RADIO} />
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="truncate">{label(d)}</span>
                {d === systemRecommendation && (
                  <SuggestedTag />
                )}
              </span>
              <KbdHint>{String(i + 1)}</KbdHint>
            </label>
          ))}
        </div>
      </fieldset>

      {decision === "no_pursue" && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-pass`} className={FIELD_LABEL}>
            Reason for pass <Optional />
          </label>
          <ChoiceSelect
            id={`${ids}-pass`}
            value={passReason}
            onValueChange={setPassReason}
            placeholder="Choose the reason the CRM records"
            options={PASS_REASONS.map((r) => ({ value: r, label: r }))}
            className="max-w-sm"
          />
        </div>
      )}

      <fieldset>
        <legend className={LEGEND}>Who decided</legend>
        <div className="grid gap-1.5 @lg:grid-cols-3">
          {LANES.map((l, i) => (
            <label key={l.value} className={choiceClass(lane === l.value)}>
              <input type="radio" name="lane" value={l.value} checked={lane === l.value} onChange={() => setLane(l.value)} className={RADIO} />
              <span className="flex-1 truncate">{l.label}</span>
              <KbdHint>{`⇧${i + 1}`}</KbdHint>
            </label>
          ))}
        </div>
        {/* Audit IX-27: the lane's help sits under the choices, not in a hover-only title. */}
        <p className={`${HELP} mt-1.5`}>{LANES.find((l) => l.value === lane)?.help}</p>
      </fieldset>

      {exec && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-exec`} className={FIELD_LABEL}>
            Executive who decided
          </label>
          <ChoiceSelect
            id={`${ids}-exec`}
            value={executive}
            onValueChange={setExecutive}
            placeholder="Choose a person"
            options={executives.map((p) => ({ value: p.id, label: p.title ? `${p.name}, ${p.title}` : p.name }))}
            className="max-w-sm"
          />
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-rationale`} className={FIELD_LABEL}>
          {differs ? "Why, and why it differs from the suggestion" : "Rationale"}
        </label>
        {differs && (
          <p className={HELP}>
            The package suggests {label(systemRecommendation ?? "").toLowerCase()}. You&rsquo;re recording {label(decision).toLowerCase()}. Both stay on the record.
          </p>
        )}
        <Textarea
          id={`${ids}-rationale`}
          name="rationale"
          value={rationale}
          onChange={(e) => setRationale(e.target.value)}
          className="min-h-16"
          placeholder={differs ? "What the package missed, or what outweighs it" : "Why this call, in the words you'd use in the debrief"}
        />
      </div>

      {/* Audit RF-14 (P2): who, the decision and why are the act; the rest waits behind "Add detail". */}
      <details className="group/detail">
        <summary className={cn(LINK_ALONE, "w-fit cursor-pointer list-none text-table select-none [&::-webkit-details-marker]:hidden")}>
          <span className="group-open/detail:hidden">Add detail</span>
          <span className="hidden group-open/detail:inline">Hide detail</span>
          <span className="text-muted-foreground"> · next action, conditions, evidence</span>
        </summary>
        <div className="mt-3 flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-next`} className={FIELD_LABEL}>
          Next action
        </label>
        <input
          id={`${ids}-next`}
          name="next_action"
          value={nextAction}
          onChange={(e) => {
            setNextAction(e.target.value);
            setNextEdited(true);
          }}
          autoComplete="off"
          placeholder="Confirm tier and plan"
          className="h-(--control-h) w-full rounded-sm border border-input bg-surface px-2 text-table placeholder:text-tertiary focus-visible:focus-ring"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-conditions`} className={FIELD_LABEL}>
          Conditions accepted <span className="font-normal text-muted-foreground">(optional, one per line)</span>
        </label>
        <Textarea id={`${ids}-conditions`} name="conditions" className="min-h-12" placeholder="What has to be true for this to hold" />
      </div>

      {evidence.length > 0 && (
        <fieldset>
          <legend className={LEGEND}>
            Evidence considered <Optional />
          </legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {evidence.map((e) => (
              <label key={e.value} className="flex items-center gap-1.5 text-table">
                <input type="checkbox" name="evidence_reference_ids" value={e.value} className={`size-3.5 ${CHOICE_INPUT}`} />
                {e.label}
              </label>
            ))}
          </div>
        </fieldset>
      )}

        </div>
      </details>

      <ActFooter
        act={actLabel ?? (exec ? (decision ? `${ACT_WORDS[decision]} as an executive override` : "Record executive override") : (ACT_WORDS[decision] ?? "Record pursue decision"))}
        actorName={actorName}
        pending={pending}
        missing={missing}
        error={error}
      />
    </form>
  );
}
