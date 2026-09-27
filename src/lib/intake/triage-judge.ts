import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import type { IntakeClassificationOutputT } from "@/lib/ai-gateway/tasks/intake-classifier";
import { LINE_OF_BUSINESS, type LineOfBusiness } from "@/lib/domain/enums";
import { readChoice, readNoul } from "@/lib/ai-gateway/judge-read";
import { dueFrom } from "./prefill";
import { daysLeft, endOfDayIn } from "@/lib/time/zone";

/**
 * D-035. Jev reads the labels of an inbound notice (does TSI do this work, which line of
 * business, is the buyer in Canada, what kind of request, how urgent) in one call beside
 * AI-TASK-001. AI-TASK-001 still writes the reason and the citations a person reads; Jev's
 * calibrated numbers decide the labels it is sure of, and a disagreement about fit goes to an
 * owner instead of closing or advancing on one read.
 *
 * Checked live on 13 notices before building: every clear fit and non-fit read 0.86 to 1.00
 * the right way, a vendor questionnaire read 0.52 fit (under the line, so the written read
 * stands), and only the Canadian notice read Canada above 0.39 (0.98). The line-of-business
 * question reads the service, not the buyer's country, so Canada is its own question.
 */

type ModelLabels = NonNullable<IntakeClassificationOutputT["result"]>;
type Rfx = ModelLabels["rfx_type"];
type Urgency = ModelLabels["urgency"];

const FIT: Record<string, string> = {
  potential_fit:
    "Asks for work TSI does or might do: collections, receivables recovery, healthcare revenue cycle or patient billing, call center or BPO, loan servicing, receivables software",
  obvious_non_fit: "Plainly asks for work TSI does not do (construction, janitorial, IT hardware, catering, legal services), or is not a request for work at all",
  unclear: "Says too little to tell what is being bought",
};
const LOB: Record<LineOfBusiness, string> = {
  ARM: "accounts receivable management, third-party and first-party collections",
  HCRCM: "healthcare revenue cycle management",
  CXBPO: "call center, customer experience and business process outsourcing",
  DEBTNEXT: "DebtNext software platform",
  LOAN_SERVICING: "loan servicing (UAS)",
  VETVANTAGE: "VetVantage, veterans and government programs",
  TSI_CANADA: "TSI Canada",
  OTHER: "none of these, or TSI as a company",
};
/** D-041: the CRM's RFP Type picklist, so the read can fill the CRM's field. */
const RFX: Record<Rfx, string> = {
  rfp: "request for proposal",
  rfi: "request for information",
  rfq: "request for quotation",
  ifb: "invitation for bid",
  itb: "invitation to bid",
  itn: "invitation to negotiate",
  sources_sought: "sources sought notice or market research",
  other: "another kind of request, such as a vendor or security questionnaire",
  unknown: "cannot tell",
};
/**
 * Jev audit step 9. Whether the notice is new work, an addendum to a solicitation already issued,
 * or the buyer's decision on one. A word list used to decide it, and "questions and answers are due
 * October 10" in a new RFP read as an addendum. Checked live on 12 notices: every one read the
 * right kind at 0.89 to 1.00, including two new RFPs that mention a Q&A, a "responses to vendor
 * questions" sheet and a "successful proposer" letter the word list missed. Asked beside the
 * other labels, it moved them at most 0.05 on four notices.
 */
export const NOTICE_KINDS = {
  new_request: "a new solicitation, request for work or sources sought notice, even one that mentions questions, answers or a future amendment",
  addendum: "changes, answers or clarifications to a solicitation already issued: an addendum, amendment, Q&A sheet or bulletin",
  award_notice: "the buyer's decision on a solicitation already answered: an award, intent to award, regret or debrief notice",
  other: "anything else, such as a newsletter, a registration reminder or a vendor questionnaire",
} as const;
export type NoticeKind = keyof typeof NOTICE_KINDS;

const URGENCY: Record<Urgency, string> = {
  urgent: "due within 7 days",
  high: "due in 8 to 14 days",
  normal: "due in more than 14 days",
  low: "no deadline, or for information only",
  unknown: "no date given",
};

/**
 * Jev audit step 8. Counting days to a date is one of Jev's known weak spots, and the notice's
 * own due date is already read in code (prefill's `dueFrom`), so urgency comes from that date
 * when the notice names one. Jev is asked only when it names none. Past due reads as urgent.
 */
export function urgencyFromDue(notice: string, today: Date): Urgency | null {
  const due = dueFrom(notice, today);
  if (!due) return null;
  const days = daysLeft(endOfDayIn(due.day), today);
  if (days === null) return null;
  return days <= 7 ? "urgent" : days <= 14 ? "high" : "normal";
}

function questions(today: string, askUrgency = true): JudgeQuestion[] {
  return [
    { kind: "choice", id: "fit", question: "Is this inbound notice a potential fit for TSI?", options: Object.keys(FIT), descriptions: FIT },
    { kind: "choice", id: "lob", question: "Which TSI line of business would respond to it?", options: Object.keys(LOB), descriptions: LOB },
    { kind: "noul", id: "canada", question: "Is the buyer in Canada?" },
    { kind: "choice", id: "rfx", question: "What kind of request is it?", options: Object.keys(RFX), descriptions: RFX },
    { kind: "choice", id: "kind", question: "What is this notice?", options: Object.keys(NOTICE_KINDS), descriptions: NOTICE_KINDS },
    ...(askUrgency ? [{ kind: "choice" as const, id: "urgency", question: `How urgent is the response, given today is ${today}?`, options: Object.keys(URGENCY), descriptions: URGENCY }] : []),
  ];
}

interface LabelRead<T extends string> {
  label: T;
  probability: number;
}

export interface TriageRead {
  /** `probabilities` holds every fit label's share, so the meter can read the stored label's. */
  fit: (LabelRead<string> & { probabilities?: Record<string, number> }) | null;
  line_of_business: LabelRead<LineOfBusiness> | null;
  canada: number | null;
  rfx_type: LabelRead<Rfx> | null;
  urgency: LabelRead<Urgency> | null;
  /** Jev audit step 9. Absent on reads made before it. */
  notice_kind?: LabelRead<NoticeKind> | null;
  calibrated: boolean;
  /** Audit H12: the notice carried a line addressed to AI readers, taken out before the read. */
  planted?: boolean;
}

export async function triageRead(
  gateway: Pick<AiGateway, "judge">,
  notice: string,
  opts: { correlation_id: string; today?: Date },
): Promise<TriageRead | null> {
  const now = opts.today ?? new Date();
  const today = now.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  const counted = urgencyFromDue(notice, now);
  try {
    const result = await gateway.judge({ notice }, questions(today, counted === null), { rfp_id: null, correlation_id: opts.correlation_id, feature: "intake_triage" });
    const choiceOf = <T extends string>(id: string, allowed: readonly string[]): LabelRead<T> | null => {
      const a = readChoice(result, id);
      return a && allowed.includes(a.choice) ? { label: a.choice as T, probability: a.probability } : null;
    };
    return {
      fit: (() => {
        const f = choiceOf("fit", Object.keys(FIT));
        return f && { ...f, probabilities: readChoice(result, "fit")!.probabilities };
      })(),
      line_of_business: choiceOf<LineOfBusiness>("lob", LINE_OF_BUSINESS),
      canada: readNoul(result, "canada"),
      rfx_type: choiceOf<Rfx>("rfx", Object.keys(RFX)),
      urgency: counted ? { label: counted, probability: 1 } : choiceOf<Urgency>("urgency", Object.keys(URGENCY)),
      notice_kind: choiceOf<NoticeKind>("kind", Object.keys(NOTICE_KINDS)),
      calibrated: result.calibrated,
      ...(result.planted_removed ? { planted: true } : {}),
    };
  } catch {
    // Judge unavailable. The written read's labels stand.
    return null;
  }
}

export interface TriagedLabels {
  classification: ModelLabels["classification"];
  recommended_action: ModelLabels["recommended_action"];
  recommended_line_of_business: ModelLabels["recommended_line_of_business"];
  rfx_type: Rfx;
  urgency: Urgency;
  recommendation_confidence: number;
  /** One sentence added to the written reason when Jev and it disagree about fit. Null otherwise. */
  note: string | null;
}

const FITTING = new Set<string>(["potential_fit", "needs_registration", "needs_package_download"]);

/** The labels to store: Jev's where it clears `accept`, the written read's elsewhere. Pure. */
export function applyTriage(model: ModelLabels, read: TriageRead | null, accept: number): TriagedLabels {
  const base: TriagedLabels = {
    classification: model.classification,
    recommended_action: model.recommended_action,
    recommended_line_of_business: model.recommended_line_of_business,
    rfx_type: model.rfx_type,
    urgency: model.urgency,
    recommendation_confidence: model.recommendation_confidence,
    note: null,
  };
  if (!read) return base;
  const sure = <T extends string>(p: LabelRead<T> | null): p is LabelRead<T> => p !== null && p.probability >= accept;
  const est = read.calibrated ? "" : ", estimated";

  const out = { ...base };
  if (read.canada !== null && read.canada >= accept) out.recommended_line_of_business = "TSI_CANADA";
  else if (sure(read.line_of_business)) out.recommended_line_of_business = read.line_of_business.label;
  if (sure(read.rfx_type)) out.rfx_type = read.rfx_type.label;
  if (sure(read.urgency)) out.urgency = read.urgency.label;

  const jevNonFit = sure(read.fit) && read.fit.label === "obvious_non_fit";
  if (read.planted) {
    // Audit H12: the written read saw the planted line too (fenced), so an owner decides either way.
    Object.assign(out, { classification: "needs_owner_review", recommended_action: "route", note: "The notice carries a line addressed to AI readers, so an owner looks before it goes anywhere." });
  } else if (model.classification === "obvious_non_fit" && !jevNonFit) {
    // Prefer a false-positive review over closing something relevant (P001): a close needs both reads.
    const p = read.fit ? `${read.fit.label.replace(/_/g, " ")} ${read.fit.probability.toFixed(2)}` : "no read";
    Object.assign(out, { classification: "needs_owner_review", recommended_action: "route", note: `Jev does not read this as a clear non-fit (${p}${est}), so an owner looks before it closes.` });
  } else if (FITTING.has(model.classification) && jevNonFit) {
    Object.assign(out, {
      classification: "needs_owner_review",
      recommended_action: "route",
      note: `Jev reads this as work TSI does not do (${read.fit!.probability.toFixed(2)}${est}), so an owner confirms before it goes further.`,
    });
  }
  // Adversarial M4: the meter shows how likely the label that was stored is, not whichever label Jev
  // picked. A fitting label reads potential_fit's share, a close reads obvious_non_fit's; a routed
  // item keeps the written read's own confidence.
  if (read.fit) {
    const share = (label: string) => read.fit!.probabilities?.[label] ?? (read.fit!.label === label ? read.fit!.probability : 1 - read.fit!.probability);
    if (FITTING.has(out.classification)) out.recommendation_confidence = share("potential_fit");
    else if (out.classification === "obvious_non_fit") out.recommendation_confidence = share("obvious_non_fit");
  }
  return out;
}
