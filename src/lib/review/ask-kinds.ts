/**
 * What each kind of send to an expert asks (D-270, D-271, D-412), in one table that every place reads instead of
 * naming a kind. A new kind is a new row here. Pure: the expert's page, Requirements and Ask all import it.
 *
 * - answer_and_confirm: the range's questions to answer and its gates to confirm, row by row.
 * - confirm_only (D-271): one "can TSI meet everything in this section?" for the whole range.
 * - complete_form (D-412): one form to fill in and send back, its pages to download.
 */
import { EXPERT_ASK_KIND as ASK_KINDS } from "@/lib/domain/enums";

export { ASK_KINDS };
export type AskKind = (typeof ASK_KINDS)[number];

export interface AskKindRules {
  /** One item per row of the range, each with its own question; otherwise the send is one item. */
  rowByRow: boolean;
  /** Its one answer counts on every gate inside the range (D-271). */
  coversGates: boolean;
  /** It is a form on Forms and exhibits: its item is the form, its answer the copy that comes back. */
  form: boolean;
  /** The expert can send files with the answer (D-399, D-412). */
  takesFiles: boolean;
  /**
   * The verdicts its one item takes, with the refusal for any other; null when a verdict goes only on a gate's
   * question, as row by row and confirm only ask. A form takes only "not ours" (D-455): never that TSI meets it.
   */
  verdicts: { only: string[]; refusal: string } | null;
  /** It holds its file or section, so a second send of the same range goes to its link instead. */
  holdsRange: boolean;
  /** What the expert's link list says the send is. */
  linkLine: string;
  /** Put after the expert's name on Sent to experts. */
  nameNote: string;
  /** What Ask's Requirements view says the expert was asked. */
  asked: string;
  /** How far it has got, in words, for the sender; `closed` is how a closed send says an unanswered one. */
  progress: (p: { answered: number; total: number; cannot: number; closed?: boolean }) => string;
  /** The sender's button that closes it, given the expert's first name. */
  close: (first: string) => string;
  /** How far it has got, in words, on the expert's own list. */
  onLink: (p: { answered: number; total: number }) => string;
}

const rowWords = ({ answered, total }: { answered: number; total: number }) => `${answered} of ${total} answered`;

export const ASK_KIND_RULES: Record<AskKind, AskKindRules> = {
  answer_and_confirm: {
    rowByRow: true,
    coversGates: false,
    form: false,
    takesFiles: false,
    verdicts: null,
    holdsRange: true,
    linkLine: "The whole document, in order",
    nameNote: "",
    asked: "to answer and confirm",
    progress: rowWords,
    close: () => "Close review",
    onLink: rowWords,
  },
  confirm_only: {
    rowByRow: false,
    coversGates: true,
    form: false,
    takesFiles: true,
    verdicts: null,
    holdsRange: true,
    linkLine: "Confirm TSI can comply",
    nameNote: ", only to confirm",
    asked: "only to confirm",
    progress: ({ answered, cannot, closed }) => (cannot ? "Cannot meet this as written" : answered ? "Meets it" : closed ? "Not answered" : "Waiting"),
    close: () => "Close review",
    onLink: rowWords,
  },
  complete_form: {
    rowByRow: false,
    coversGates: false,
    form: true,
    takesFiles: true,
    verdicts: { only: ["not_ours"], refusal: "Upload the completed copy, or say who should fill it in." },
    holdsRange: false,
    linkLine: "A form to fill in and send back",
    nameNote: ", to fill in",
    asked: "to fill in a form and send it back",
    progress: ({ answered }) => (answered ? "Sent back" : "No copy back yet"),
    close: (first) => `Close ${first}'s send`,
    onLink: ({ answered }) => (answered ? "Sent back" : "No copy back yet"),
  },
};

/** The rules for a send's kind; a row from before kinds is answer_and_confirm. */
export const askKind = (kind: AskKind | null | undefined): AskKindRules => ASK_KIND_RULES[kind ?? "answer_and_confirm"];

/** The kinds whose rules say so, for a query over sends. */
export const askKindsWhere = (test: (r: AskKindRules) => boolean): AskKind[] => ASK_KINDS.filter((k) => test(ASK_KIND_RULES[k]));
