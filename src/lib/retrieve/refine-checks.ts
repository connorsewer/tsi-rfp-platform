import type { JudgeQuestion } from "@/lib/ai-gateway/contracts";

export type QualityFlag = "empty" | "pointer_only" | "placeholder";

const POINTER = /^(please\s+)?(see|refer to|reference|as per)\b|\bsee (the )?(attached|attachment|exhibit|appendix|response to)\b|^(n\/?a|not applicable|none)\.?$/i;
const PLACEHOLDER = /\[[^\]\n]{2,40}\]|<<[^>\n]+>>|\{\{[^}\n]+\}\}|\bX{3,}\b|\bTBD\b/;

/** An answer that is only an attachment's file name ("TSI COI 2025.pdf;"): the file is not in the library. */
const ATTACHMENT_ONLY = /^(?:[^\n;]{1,150}\.(?:pdf|docx?|xlsx?|pptx?|csv|zip|msg|txt)\s*[;,]?\s*)+$/i;
/** Markers the import writes on purpose (D-045): a picture's place and the client's name. Not placeholders. */
const IMPORT_MARKERS = /\[image(?: \d+)?\]|\[ClientName\]/gi;

export function qualityFlags(body: string): QualityFlag[] {
  const t = body.trim();
  if (!t) return ["empty"];
  const out: QualityFlag[] = [];
  if (t.length < 160 && (POINTER.test(t) || ATTACHMENT_ONLY.test(t))) out.push("pointer_only");
  if (PLACEHOLDER.test(t.replace(IMPORT_MARKERS, ""))) out.push("placeholder");
  return out;
}

export function interchangeableQuestion(): JudgeQuestion {
  return {
    kind: "noul",
    id: "interchangeable",
    question:
      "These are two answers from TSI's RFP answer library. Could answer B be given in place of answer A, for the same question, without changing any fact, figure, name, date, line of business, scope or commitment TSI states?",
  };
}

export function contradictsQuestion(): JudgeQuestion {
  return {
    kind: "noul",
    id: "contradicts",
    question:
      "These two answers from TSI's RFP answer library respond to the same question. Do they state different facts for it (a different number, date, name, yes or no, certification or scope), so that at most one of them can be current?",
  };
}

/** Figures an answer states ("20 offices", "$1.5B", "99.5%"), normalized. Years count: a changed year is a changed fact. */
function numbersIn(text: string): Set<string> {
  return new Set((text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => n.replace(/,/g, "").replace(/\.0+$/, "")));
}

/** D-047: both answers state figures and the figures differ. */
export function numbersDiffer(a: string, b: string): boolean {
  const x = numbersIn(a);
  const y = numbersIn(b);
  if (!x.size || !y.size || x.size !== y.size) return x.size > 0 && y.size > 0;
  for (const n of x) if (!y.has(n)) return true;
  return false;
}
