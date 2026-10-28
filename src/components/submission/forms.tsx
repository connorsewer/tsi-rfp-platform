"use client";

import { Optional } from "@/components/tsi/form-field";
import { useId, useState } from "react";
import { label } from "@/components/rfp/labels";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { ActFooter, FIELD_LABEL, HELP, LEGEND, RADIO, ReasonField, choiceClass, submitOnModEnter, useActSubmit, type ActResult } from "@/components/tsi/human-act";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { LossTheme } from "@/lib/outcomes/lessons";
import { LOSS_THEME_LABEL, LOSS_THEME_ORDER, reasonWithThemes } from "@/lib/outcomes/loss-themes";
import { CRM_DISPOSITIONS } from "@/lib/outcomes/crm-dispositions";
import { SuggestedTag } from "@/components/tsi/suggested-tag";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

type Submit = (rfp_id: string, formData: FormData) => Promise<ActResult>;

/** The "not set" row of a pick list; the ui Select shows an empty value as its placeholder. */
const NOT_SET = "__not_set";


/** A radio row per option, nothing checked until a person picks (DESIGN.md "Don't preselect the human choice"). */
function Choices({ legend, name, options, value, onChange, suggested, cols = 3 }: { legend: string; name: string; options: readonly string[]; value: string; onChange: (v: string) => void; suggested?: string | null; cols?: 2 | 3 }) {
  return (
    <fieldset>
      <legend className={LEGEND}>{legend}</legend>
      <div className={cols === 3 ? "grid gap-1.5 @lg:grid-cols-3" : "grid gap-1.5 @md:grid-cols-2"}>
        {options.map((o) => (
          <label key={o} className={choiceClass(value === o)}>
            <input type="radio" name={`${name}_choice`} value={o} checked={value === o} onChange={() => onChange(o)} className={RADIO} />
            <span className="truncate">{label(o)}</span>
            {o === suggested && <SuggestedTag />}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Text({ id, name, title, help, value, onChange, onFocus, placeholder, rows = 2 }: { id: string; name: string; title: React.ReactNode; help?: string; value: string; onChange: (v: string) => void; onFocus?: (el: HTMLTextAreaElement) => void; placeholder?: string; rows?: number }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={FIELD_LABEL}>
        {title}
      </label>
      {help && <p className={HELP}>{help}</p>}
      <Textarea id={id} name={name} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} onFocus={onFocus ? (e) => onFocus(e.currentTarget) : undefined} className="min-h-14" placeholder={placeholder} />
    </div>
  );
}


/**
 * submit.md "Authorize the submission", HumanActForm shape (rule 12). The unmet blocking
 * items and the package checksum sit on top; nothing is preselected; a rationale is
 * required, and conditions are too while any blocking item is unmet.
 */
export function AuthorizationForm({
  rfpId,
  actorName = "Nikki Parker",
  methods,
  suggestedMethod,
  methodWords,
  unmet,
  checksum,
  files,
  submit,
  primary = true,
  unmetListedAt,
}: {
  rfpId: string;
  actorName?: string;
  methods: readonly string[];
  /** Where the page already lists the unmet items (Readiness): the form names the count and links there instead of listing them again. */
  unmetListedAt?: string;
  /** Rule 11: false while another form on the page is the one ⌘↵ presses. */
  primary?: boolean;
  /** What the package says about the method: a dashed mark, never a preselection. */
  suggestedMethod?: string | null;
  /** How the package itself words the method (Fields), shown under the choice so the two read as one fact. */
  methodWords?: string | null;
  unmet: Array<{ label: string; detail: string }>;
  checksum: string;
  /** What the authorization covers, each with its export time already in words (null for an exhibit, which no export makes). */
  files: Array<{ name: string; exportedAt: string | null }>;
  submit: Submit;
}) {
  const ids = useId();
  const [method, setMethod] = useState("");
  const [version, setVersion] = useState("v1");
  // One line per unmet item, so each condition names the item it is for.
  const [prefilled] = useState(() => unmet.map((u) => u.label));
  const [prefill] = useState(() => conditionLines(unmet));
  const [conditions, setConditions] = useState(prefill);
  const [rationale, setRationale] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(
    rfpId,
    submit,
    () => {
      setConditions("");
      setRationale("");
    },
    {
      snapshot: () => ({ method, version, conditions, rationale }),
      restore: (d) => {
        setMethod(d.method);
        setVersion(d.version);
        setConditions(d.conditions);
        setRationale(d.rationale);
      },
    },
  );
  const written = writtenConditions(conditions, new Set([...prefilled, ...unmet.map((u) => u.label)]));
  // One written condition is enough (authorizeSubmission's rule); a line left as only an item's name is not one.
  const missing = !method
    ? "Choose how it's being submitted."
    : unmet.length > 0 && !written
      ? `In Conditions, write who agreed to the ${unmet.length === 1 ? "unmet item" : `${unmet.length} unmet items`} and how.`
      : !rationale.trim()
        ? "Say why it's ready."
        : null;

  return (
    <form
      id="authorize-form"
      className="@container flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        fd.set("submission_method", method);
        fd.set("package_version", version.trim() || "v1");
        fd.set("conditions", written);
        fd.set("rationale", rationale.trim());
        run(fd, setError);
      }}
    >
      {/* Plain lines, not a box: the form already sits in its section's card. The blocker count is the rail's, once; the press names what is missing. */}
      <div className="flex flex-col gap-1.5 text-table">
        {unmet.length > 0 && !unmetListedAt && (
          <>
            <p className="font-semibold">
              {unmet.length} blocking {unmet.length === 1 ? "item is" : "items are"} not met
            </p>
            <ul className="flex list-disc flex-col gap-0.5 pl-4 marker:text-tertiary">
              {unmet.map((u) => (
                <li key={u.label} className="text-pretty">
                  {u.label}. <span className="text-muted-foreground">{u.detail}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {/* What the press covers, at the point of decision: the files and when each was exported, under the version typed below. */}
        {files.length === 0 ? (
          <p className="text-muted-foreground">Nothing is exported yet, so this authorization covers no files.</p>
        ) : (
          <>
            <p>
              Package {version.trim() || "v1"} covers {files.length === 1 ? "1 file" : `${files.length} files`}:
            </p>
            <ul className="flex list-disc flex-col gap-0.5 pl-4 marker:text-tertiary">
              {files.map((f) => (
                <li key={f.name} className="min-w-0 text-pretty">
                  <span className="break-all">{f.name}</span>
                  <span className="text-muted-foreground">{f.exportedAt ? `, exported ${f.exportedAt}` : ", exhibit sent with the Word document"}</span>
                </li>
              ))}
            </ul>
            {/* The fingerprint an auditor matches against the files sent; the first 16 characters, in the line's own type. */}
            <p className="text-muted-foreground">
              Package fingerprint <span className="text-foreground tabular-nums">{checksum.slice(0, 16)}</span>
            </p>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-4">
        <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1.5">
          <label htmlFor={`${ids}-method`} className={FIELD_LABEL}>
            Submission method
          </label>
          <ChoiceSelect
            id={`${ids}-method`}
            value={method}
            onValueChange={setMethod}
            placeholder="Choose how it is submitted"
            options={methods.map((m) => ({ value: m, label: m === suggestedMethod ? `${label(m)} (suggested by the package)` : label(m) }))}
            className="max-w-sm"
          />
          {methodWords && <p className="text-meta text-pretty text-muted-foreground">The package says: {methodWords}</p>}
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-version`} className={FIELD_LABEL}>
            Package version
          </label>
          <Input id={`${ids}-version`} value={version} onChange={(e) => setVersion(e.target.value)} className="w-32" autoComplete="off" />
        </div>
      </div>
      <Text
        id={`${ids}-conditions`}
        name="conditions"
        title={unmet.length > 0 ? "Conditions" : <>Conditions <Optional /></>}
        help={unmet.length > 0 ? "Write who agreed to the unmet items and how. One line for each is clearest. A condition is the only way past an unmet item, and it stays on the record." : "One per line. They stay on the record."}
        onFocus={(el) => {
          // Prefilled and untouched: the cursor goes after the first item's name, where the writing starts.
          if (el.value !== prefill) return;
          const end = el.value.indexOf("\n") === -1 ? el.value.length : el.value.indexOf("\n");
          requestAnimationFrame(() => el.setSelectionRange(end, end));
        }}
        value={conditions}
        onChange={setConditions}
        placeholder="Who agreed to each unmet item, and how"
      />
      <ReasonField id={`${ids}-rationale`} name="rationale" label="Why it's ready" value={rationale} onChange={setRationale} placeholder="What makes this package ready" />
      {/* Rule 10: while items block it, the act stays pressable (a condition is the way past them) but is not the page's ink act. */}
      {unmet.length > 0 && unmetListedAt && (
        <p className="text-table text-pretty text-muted-foreground">
          Readiness still has blocking items. To authorize anyway, write in Conditions who agreed to them and how.
        </p>
      )}
      <ActFooter act="Authorize submission" primary={primary} variant={unmet.length > 0 ? "secondary" : undefined} actorName={actorName} note={files.length === 0 ? ", for a package with no files yet. You submit it yourself." : ", for the files listed above. You submit it yourself."} pending={pending} missing={missing} error={error} />
    </form>
  );
}

/** Conditions starts with one "Item:" line per unmet item. */
function conditionLines(unmet: Array<{ label: string }>): string {
  return unmet.map((u) => `${u.label}: `).join("\n");
}

/** The conditions as sent: blank lines out, and a line that is only a checklist item's name (one met since the form opened). */
function writtenConditions(conditions: string, labels: ReadonlySet<string>): string {
  return conditions
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !(l.endsWith(":") && labels.has(l.slice(0, -1).trim())))
    .join("\n");
}

/** submit.md "Record the receipt": proof it landed, from wherever the person submitted. */
export function ReceiptForm({
  rfpId,
  actorName = "Nikki Parker",
  methods,
  confirmationTypes,
  authorizedMethod,
  submit,
  primary = true,
}: {
  rfpId: string;
  actorName?: string;
  methods: readonly string[];
  confirmationTypes: readonly string[];
  authorizedMethod?: string | null;
  submit: Submit;
  /** Rule 11: false while another form on the page is the one ⌘↵ presses. */
  primary?: boolean;
}) {
  const ids = useId();
  const [method, setMethod] = useState("");
  const [type, setType] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [evidence, setEvidence] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(rfpId, submit, undefined, {
    snapshot: () => ({ method, type, identifier, evidence }),
    restore: (d) => {
      setMethod(d.method);
      setType(d.type);
      setIdentifier(d.identifier);
      setEvidence(d.evidence);
    },
  });
  const missing = !method ? "Choose how it was submitted." : !type ? "Choose the proof it arrived." : null;

  return (
    <form
      id="receipt-form"
      className="@container flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        fd.set("submission_method", method);
        fd.set("confirmation_type", type);
        fd.set("confirmation_identifier", identifier);
        fd.set("evidence_references", evidence);
        run(fd, setError);
      }}
    >
      <Choices legend="How it was submitted" name="receipt_method" options={methods} value={method} onChange={setMethod} suggested={authorizedMethod} />
      <Choices legend="Proof it arrived" name="confirmation" options={confirmationTypes} value={type} onChange={setType} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-identifier`} className={FIELD_LABEL}>
          Confirmation number <Optional />
        </label>
        <p className={HELP}>Without one, the submission is recorded as sent but not yet confirmed.</p>
        <Input id={`${ids}-identifier`} value={identifier} onChange={(e) => setIdentifier(e.target.value)} className="max-w-72 font-mono" autoComplete="off" placeholder="SGI-RFP-26-26-0041" />
      </div>
      <Text id={`${ids}-evidence`} name="evidence_references" title={<>Evidence <Optional /></>} help="One per line: a file name, a screenshot, or an email subject." value={evidence} onChange={setEvidence} placeholder="portal-confirmation.png" />
      <p className={HELP}>Capture the proof from wherever the person actually submitted.</p>
      <ActFooter act="Record receipt" primary={primary} actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}

/** submit.md "Record the outcome". Final outcome has no default; two disagreeing sources file a mismatch. */
/** D-118. What a read of the notice or the debrief notes proposes for the outcome form. */
export interface OutcomeSuggestion {
  final_outcome: string;
  reason: string;
  themes: LossTheme[];
  feedback: string;
}

export function OutcomeForm({ rfpId, actorName = "Nikki Parker", outcomes, submit, suggested }: { rfpId: string; actorName?: string; outcomes: readonly string[]; submit: Submit; suggested?: OutcomeSuggestion }) {
  const ids = useId();
  const [outcome, setOutcome] = useState(suggested?.final_outcome ?? "");
  const [deal, setDeal] = useState("");
  const [reason, setReason] = useState(suggested?.reason ?? "");
  const [themes, setThemes] = useState<LossTheme[]>(suggested?.themes ?? []);
  const [feedback, setFeedback] = useState(suggested?.feedback ?? "");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(rfpId, submit, undefined, {
    snapshot: () => ({ outcome, deal, reason, themes, feedback }),
    restore: (d) => {
      setOutcome(d.outcome);
      setDeal(d.deal);
      setReason(d.reason);
      setThemes(d.themes);
      setFeedback(d.feedback);
    },
  });
  const missing = !outcome ? "Choose the final outcome." : null;

  return (
    <form
      id="outcome-form"
      className="@container flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        fd.set("final_outcome", outcome);
        fd.set("deal_status", deal);
        fd.set("outcome_reason", outcome === "lost" ? reasonWithThemes(themes, reason) : reason);
        fd.set("client_feedback", feedback);
        run(fd, setError);
      }}
    >
      {suggested && <p className={HELP}>Filled in from the notes you pasted. Check each field, then record it.</p>}
      <Choices legend="Final outcome" name="final_outcome" options={outcomes.filter((o) => o !== "unknown")} value={outcome} onChange={setOutcome} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-deal`} className={FIELD_LABEL}>
          CRM final status <Optional />
        </label>
        <ChoiceSelect
          id={`${ids}-deal`}
          value={deal || NOT_SET}
          onValueChange={(v) => setDeal(v === NOT_SET ? "" : v)}
          options={[{ value: NOT_SET, label: "Not set in the CRM yet" }, ...CRM_DISPOSITIONS.map((d) => ({ value: d, label: d }))]}
          className="max-w-sm"
        />
      </div>
      {outcome === "lost" && (
        <fieldset>
          <legend className={LEGEND}>
            Main reasons <Optional />
          </legend>
          <div className="grid gap-1.5 @lg:grid-cols-3">
            {LOSS_THEME_ORDER.map((t) => {
              const on = themes.includes(t);
              return (
                <label key={t} className={choiceClass(on)}>
                  <input type="checkbox" checked={on} onChange={() => setThemes((all) => (on ? all.filter((x) => x !== t) : [...all, t]))} className={RADIO} />
                  <span className="truncate">{LOSS_THEME_LABEL[t]}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
      <Text id={`${ids}-reason`} name="outcome_reason" title={<>{outcome === "lost" ? "More detail" : "Why"} <Optional /></>} value={reason} onChange={setReason} placeholder="Awarded on price and Canadian footprint." />
      <Text id={`${ids}-feedback`} name="client_feedback" title={<>Client feedback <Optional /></>} value={feedback} onChange={setFeedback} placeholder="What the client said in the award letter or debrief call." />
      <p className={HELP}>The RFP closes when the CRM&rsquo;s final status matches the final outcome. If they disagree, a person decides which one is correct.</p>
      <ActFooter act="Record outcome" actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}

/** Rule 12 "outcome mismatch resolution": the two disagreeing values on top, an outcome pick, and why. */
export function ResolveMismatchForm({
  rfpId,
  actorName = "Nikki Parker",
  dealStatus,
  disposition,
  outcomes,
  submit,
}: {
  rfpId: string;
  actorName?: string;
  dealStatus: string | null;
  disposition: string | null;
  outcomes: readonly string[];
  submit: Submit;
}) {
  const ids = useId();
  const [outcome, setOutcome] = useState("");
  const [rationale, setRationale] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(rfpId, submit, undefined, {
    snapshot: () => ({ outcome, rationale }),
    restore: (d) => {
      setOutcome(d.outcome);
      setRationale(d.rationale);
    },
  });
  const missing = !outcome ? "Choose the final outcome." : !rationale.trim() ? "Say why." : null;

  return (
    <form
      id="resolve-form"
      className="@container flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        fd.set("final_outcome", outcome);
        fd.set("rationale", rationale.trim());
        run(fd, setError);
      }}
    >
      <p className="rounded-sm bg-surface-subtle px-3 py-2 text-table text-pretty">
        The CRM says <b className="font-semibold">{dealStatus ?? "nothing"}</b>. This record says <b className="font-semibold">{disposition ?? "nothing"}</b>. Choose the final outcome and say why.
      </p>
      <Choices legend="Final outcome" name="resolve_outcome" options={outcomes.filter((o) => o !== "unknown")} value={outcome} onChange={setOutcome} />
      <Text id={`${ids}-rationale`} name="rationale" title="Why" help="Both values stay on the record next to your call." value={rationale} onChange={setRationale} placeholder="The award letter went to another vendor; the disposition was entered early." />
      <ActFooter act="Resolve outcome mismatch" actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}

/**
 * Final QA, start. Opens once every question is approved and moves the RFP to final QA.
 * The note is optional here: the sign-off is where the person says what they checked.
 */
export function StartFinalQaForm({ rfpId, actorName = "Nikki Parker", questions, submit }: { rfpId: string; actorName?: string; questions: number; submit: Submit }) {
  const ids = useId();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(rfpId, submit, () => setNote(""), { snapshot: () => note, restore: setNote });

  return (
    <form
      id="final-qa-form"
      className="@container flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        const fd = new FormData();
        fd.set("note", note.trim());
        run(fd, setError);
      }}
    >
      <p className="rounded-sm bg-surface-subtle px-3 py-2 text-table">All {questions} questions are approved.</p>
      <Text id={`${ids}-note`} name="note" title={<>What final QA covers <Optional /></>} value={note} onChange={setNote} placeholder="Read the whole package against the questionnaire and the pricing appendix." />
      <p className={HELP}>Moves the RFP to final QA. Editing an answer during QA takes its approval away until someone approves it again.</p>
      <ActFooter act="Start final QA" actorName={actorName} pending={pending} missing={null} error={error} />
    </form>
  );
}

/** Final QA, sign-off. The note is required: it is the record of what was checked. */
export function SignOffFinalQaForm({ rfpId, actorName = "Nikki Parker", submit }: { rfpId: string; actorName?: string; submit: Submit }) {
  const ids = useId();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(rfpId, submit, () => setNote(""), { snapshot: () => note, restore: setNote });
  const missing = !note.trim() ? "Say what you checked." : null;

  return (
    <form
      id="final-qa-form"
      className="@container flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        fd.set("note", note.trim());
        run(fd, setError);
      }}
    >
      <Text id={`${ids}-note`} name="note" title="What you checked" value={note} onChange={setNote} placeholder="Every answer read against the questionnaire; numbers match the registry; forms signed." rows={3} />
      <p className={HELP}>The RFP stays in final QA. Authorizing the submission comes next.</p>
      <ActFooter act="Sign off final QA" actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}

/**
 * S-01. "Forms and exhibits" reads Not checked when extraction found none. A person checks the
 * solicitation and says so, with a note of what they read; nothing is assumed from absence.
 */
export function NoArtifactsForm({ rfpId, actorName = "Nikki Parker", submit }: { rfpId: string; actorName?: string; submit: Submit }) {
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useActSubmit(rfpId, submit, () => setNote(""), { snapshot: () => note, restore: setNote });
  const missing = !note.trim() ? "Say what you checked." : null;

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={cn(LINK_ALONE, "mt-1 block text-table")}>
        Confirm none are required
      </button>
    );
  }
  return (
    <form
      className="mt-2 flex flex-col gap-3"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        fd.set("note", note.trim());
        run(fd, setError);
      }}
    >
      <Text id={`${ids}-note`} name="note" title="What you checked" value={note} onChange={setNote} placeholder="Section 5 lists the submission contents; no forms or certificates beyond the response." />
      <ActFooter act="Confirm none are required" actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}
