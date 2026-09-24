"use client";

import { useId, useState } from "react";
import { label } from "@/components/rfp/labels";
import { Textarea } from "@/components/ui/textarea";
import { PURSUIT_DECISION } from "@/lib/domain/enums";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";
import { ActFooter, FIELD_LABEL, HELP, LEGEND, RADIO, choiceClass, submitOnModEnter, typingInField, useActSubmit } from "@/components/tsi/human-act";

/**
 * The vault's three decision lanes, mapped to `decision_source`. `committee_decision`
 * stays in the enum for older rows but isn't offered: the vault names three lanes.
 */
export const LANES = [
  { value: "standard_owner_decision", label: "Decision owner", help: "The decision owner decides." },
  { value: "owner_pre_decided", label: "Owner decided earlier", help: "The owner already decided; you record it." },
  { value: "executive_override", label: "Executive override", help: "An executive decides over the lane." },
] as const;

/** Zoho RFP module "Reason for Pass" values (Connor's export, 2026-09-23). */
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
}: {
  rfpId: string;
  actorId: string;
  actorName?: string;
  systemRecommendation: string;
  decisionPackageId: string;
  /** Who can make an executive override. */
  executives?: PersonOption[];
  /** Sections 3 to 8, offered as "Evidence considered". */
  evidence?: Array<{ value: string; label: string }>;
  /** What happens after each decision, prefilled into Next action. */
  nextActions?: Partial<Record<string, string>>;
  submit: (rfp_id: string, formData: FormData) => Promise<DecideActionResult>;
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
  });

  const choose = (d: string) => {
    setDecision(d);
    if (!nextEdited) setNextAction(nextActions[d] ?? "");
  };

  const exec = lane === "executive_override";
  const differs = decision !== "" && decision !== systemRecommendation;
  const missing = !lane
    ? "Choose the lane."
    : !decision
      ? "Choose a decision."
      : exec && !executive
        ? "Name the executive."
        : !rationale.trim()
          ? differs
            ? "Say why, and why it differs from the suggestion."
            : "Say why."
          : !nextAction.trim()
            ? "Say what happens next."
            : null;

  return (
    <form
      id="pursue-form"
      className="flex flex-col gap-4"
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
        e.preventDefault();
        choose(PURSUIT_DECISION[Number(n) - 1]);
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData(e.currentTarget);
        fd.set("decision_source", lane);
        fd.set("decision", decision);
        fd.set("decision_owner_id", exec ? executive : actorId);
        if (decision === "no_pursue" && passReason) fd.set("rationale", `Reason for pass: ${passReason}. ${rationale.trim()}`);
        // One reason field: when the pick differs from the suggestion, the rationale is the override reason too.
        if (differs) fd.set("override_reason", String(fd.get("rationale") ?? "").trim());
        run(fd, setError);
      }}
    >
      <input type="hidden" name="decision_package_id" value={decisionPackageId} />

      <fieldset>
        <legend className={LEGEND}>Who decided</legend>
        <div className="grid gap-1.5 sm:grid-cols-3">
          {LANES.map((l, i) => (
            <label key={l.value} className={choiceClass(lane === l.value)} title={l.help}>
              <input type="radio" name="lane" value={l.value} checked={lane === l.value} onChange={() => setLane(l.value)} className={RADIO} />
              <span className="flex-1 truncate">{l.label}</span>
              <kbd className="kbd">⇧{i + 1}</kbd>
            </label>
          ))}
        </div>
      </fieldset>

      {exec && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-exec`} className={FIELD_LABEL}>
            Executive who decided
          </label>
          <select
            id={`${ids}-exec`}
            value={executive}
            onChange={(e) => setExecutive(e.target.value)}
            className="h-8 w-full max-w-sm rounded-sm border border-input bg-surface px-2 text-[13px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus"
          >
            <option value="" disabled>
              Choose a person
            </option>
            {executives.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title ? `${p.name}, ${p.title}` : p.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <fieldset>
        <legend className={LEGEND}>Decision</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {PURSUIT_DECISION.map((d, i) => (
            <label key={d} className={choiceClass(decision === d)}>
              <input type="radio" name="decision_choice" value={d} checked={decision === d} onChange={() => choose(d)} className={RADIO} />
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="truncate">{label(d)}</span>
                {d === systemRecommendation && (
                  <span className="inline-flex h-[18px] items-center rounded-xs border border-dashed border-border-strong bg-surface px-1 text-[11px] whitespace-nowrap text-muted-foreground">suggested</span>
                )}
              </span>
              <kbd className="kbd">{i + 1}</kbd>
            </label>
          ))}
        </div>
      </fieldset>

      {decision === "no_pursue" && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-pass`} className={FIELD_LABEL}>
            Reason for pass <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <select
            id={`${ids}-pass`}
            value={passReason}
            onChange={(e) => setPassReason(e.target.value)}
            className="h-8 w-full max-w-sm rounded-sm border border-input bg-surface px-2 text-[13px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus"
          >
            <option value="">Choose the reason Zoho records</option>
            {PASS_REASONS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-rationale`} className={FIELD_LABEL}>
          {differs ? "Why, and why it differs from the suggestion" : "Rationale"}
        </label>
        {differs && (
          <p className={HELP}>
            The package suggests {label(systemRecommendation).toLowerCase()}. You&rsquo;re recording {label(decision).toLowerCase()}. Both stay on the record.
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
          placeholder="Assign the support tier"
          className="h-8 w-full rounded-sm border border-input bg-surface px-2 text-[13px] outline-offset-2 placeholder:text-tertiary focus-visible:outline-2 focus-visible:outline-focus"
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
            Evidence considered <span className="font-normal text-muted-foreground">(optional)</span>
          </legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {evidence.map((e) => (
              <label key={e.value} className="flex items-center gap-1.5 text-[13px]">
                <input type="checkbox" name="evidence_reference_ids" value={e.value} className="size-3.5 accent-[var(--activity)]" />
                {e.label}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <ActFooter act={exec ? "Record executive override" : "Record pursue decision"} actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}
