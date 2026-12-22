import type { z } from "zod";
import { ResponseDraftOutput } from "../task-schemas";
import type { AiTask, UntrustedText } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-009 content_retrieval_and_response_draft. Vault: 05_AI/prompts/P009_Response_Drafting.md.
 * Purpose: draft one response item from governed sources. `retrieved_sources` is the frozen retrieval-snapshot set (plan §5b rule 2) —
 * still wrapped untrusted; a stale or superseded source is a real risk (05_AI/04, spike 5b).
 */
export interface ContentRetrievalAndResponseDraftInput {
  requirement_id: string;
  /** Solicitation text. Untrusted: it goes in a fenced segment, never the JSON half. */
  requirement_text: string;
  parent_context: string | null;
  /**
   * D-567. The buyer's rows this answer covers (`lib/response/covers.ts`), each fenced: part of what it
   * must answer, never sources. Absent when it covers none, so such a prompt reads as it did before.
   */
  covered_requirements?: UntrustedText[];
  /** D-651. The requirement holds a table the buyer wants filled in (`draft/fill-table.ts`), and what the RFP says about that table in its other rows. */
  table_to_fill?: { grows: boolean; asked_in: UntrustedText[] };
  /** D-651. Titles of tables this requirement names that another question answers. Buyer's words, so fenced. */
  tables_elsewhere?: UntrustedText[];
  retrieved_sources: UntrustedText[];
  format_constraints: string | null;
  /**
   * D-077. Each source's standing, an app record (JSON half): whether a person approved it, and
   * whether it was written as an answer to this very requirement. The conditions a
   * person approved it under, and whether it was written for one client.
   */
  source_standing?: Array<{
    id: string;
    standing: "approved" | "approved_with_conditions" | "unreviewed";
    written_for_this_requirement?: true;
    conditions?: string;
    written_for_one_client?: true;
    /** D-141: the entry is restricted (a client reference with named contacts, registration numbers). */
    restricted?: string;
    /** The source names a TSI company other than the bidder (rfp/entity.ts). */
    names_other_company?: string;
    writer_word?: true;
  }>;
  bidder?: string;
  /**
   * D-219. The buyer, an app record (JSON half): the issuer's name and, once a person set one, the
   * short name the team uses ("FAU"). A draft names it now and then where "the client" or "your"
   * would repeat; absent outside an RFP (a library question).
   * D-247: and, when the RFP records them, the solicitation's own name ("Invitation to Negotiate
   * (ITN)"; absent for an RFP), whether TSI serves the buyer today, and the line of business.
   */
  client?: { name: string; short_name?: string; solicitation?: string; relationship?: "existing_client" | "new_client"; segment?: string };
  /** D-202. The bidder is DebtNext or VetVantage: a TSI company selling its own product, not TSI's services. */
  branded_bidder?: true;
  /** D-178. The RFP's drafting notes: how every answer on it should read. A person writes them; fenced like the solicitation. */
  drafting_notes?: UntrustedText;
  /**
   * D-114. What the team knows about this bid (draft/bid-context.ts). Fenced like the solicitation:
   * people paste buyer and email text into these. None of it is a citable source.
   */
  bid_context?: {
    /** Kick-off answers and win themes: how TSI is positioning this bid. */
    positioning: UntrustedText[];
    /** The buyer's answers to TSI's questions, about this question or the whole RFP. */
    buyer_answers: UntrustedText[];
    /** What a TSI expert replied about this question. */
    expert_replies: UntrustedText[];
  };
  /**
   * D-115. Revise with a note: the answer as it stands (a person may have edited it) and what
   * asks for a change: a reviewer's send-back reason, an expert's reply, a buyer's answer, the
   * character limit. Both fenced.
   */
  revision?: {
    current_answer: UntrustedText;
    notes: UntrustedText[];
  };
  /**
   * D-127. The requirement asks for an executive summary or a cover letter: the RFP's other answers
   * as they stand, fenced. Not sources: the library entries they cite are the retrieved sources.
   */
  summary?: {
    kind: "executive_summary" | "cover_letter";
    answers_so_far: UntrustedText[];
  };
  /**
   * D-424. The answer prints as a section of the proposal in Word (draft.ts partHeadings): each
   * part of a long answer starts with a TSI heading, "# ", never a bold sentence. Absent for a
   * matrix note, a summary or letter, a set form, a character limit, a cell or a portal field, and
   * outside an RFP.
   */
  part_headings?: true;
  /**
   * D-515. The RFP drafts at Full (`draft/speed.ts`): every part answered in depth. Absent at
   * Standard, so a Standard prompt reads as it did before speeds, and for a summary or letter.
   */
  speed?: "full";
  /**
   * D-595. The drafting rule's lines (`draft/drafting-rule.ts`): the three sentence classes, the answer's shape and
   * each certification's wording from Facts. Built by the app, never from buyer text.
   */
  /** D-595: a bid draft's rule (`draft/drafting-rule.ts`). Absent, as for the library's own answer, every sentence keeps to the sources. */
  drafting_rule?: string[];
}

export type ResponseDraftOutputT = z.infer<typeof ResponseDraftOutput>;

/** D-651, D-407: how the buyer's table is filled in. `draft/fill-table.ts` holds the draft to its columns and rows. */
const tableToFillLines = ({ grows, asked_in }: NonNullable<ContentRetrievalAndResponseDraftInput["table_to_fill"]>) => [
  "The requirement text holds a table (lines that start and end with \"|\") the buyer wants filled in. Answer with that table, one line per row: its header line and the line of dashes under it where it has them, every column in the buyer's order and words, and every row that has a label, in order, its label unchanged. Leave the table's title out. Never add, drop, join or rename a column. A cell that is only < or ^ belongs to the cell beside or above it: keep it.",
  grows
    ? "The table ends in blank rows for the bidder's own entries. Write one row for each entry the retrieved sources, and the buyer's words here, give for this table, as many rows as that takes. Never invent an entry to fill a row."
    : "Add no row of your own.",
  "Fill a cell about the bidder only with what a retrieved source states, short, its [id] citation after the words. A column that asks for the buyer's own requirement, such as the performance the contract requires, is filled from the buyer's words in this prompt, with no citation, and stays empty where they do not say. Put each value under the column it answers: never a requirement of the buyer as a result of the bidder.",
  "Leave a cell empty (\"|  |\") where nothing here states its value, and name each one in open_questions: never a [To confirm: ...] blank, \"N/A\" or an estimate in a cell. Leave a cell for the bidder's price, fee, commission or the percentage it charges empty whatever a source says: the person who owns pricing writes those. A performance figure, such as a service level or a result, is not a price.",
  "One or two sentences before the table may answer the rest of the requirement.",
  ...(asked_in.length ? ["asks_for_table segments are what the RFP says about this table in its other parts: follow them for what the table must show. Like the requirement segment, they are never sources: never cite them."] : []),
];

/** D-651, part 4: when an answer is a table the RFP gives no template for. Only for an answer that prints as a section: a cell, a field or a limit has no room for one. */
const OWN_TABLE =
  "A requirement, or one part of it, asks for a table when it names one (a table, matrix, chart or grid), and also when it asks for the same facts about each of several things, such as staff by role and month, or a rate for each service and year. Then give those facts once, in one table after the lead-in, or under that part's own heading: a header line in the buyer's own words, the line of dashes under it, and one line per row (\"| Role | Month 1 | Month 2 |\"), with a row and a column for everything the requirement names, in its order. A cell holds a few words or a figure, its [id] citation after it, and a missing hard fact is a [To confirm: ...] blank in its own cell. What needs explaining goes in sentences around the table. One fact about each thing, a list, a description, a process or a client reference is not such a table.";

export const contentRetrievalAndResponseDraftTask: AiTask<ContentRetrievalAndResponseDraftInput, ResponseDraftOutputT> = {
  id: "AI-TASK-009",
  version: "2.1.0",
  tier: "reasoning",
  temperature: 0.2,
  outputSchema: ResponseDraftOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        ...(input.drafting_rule ? { drafting: true as const } : {}),
        purpose: "Draft one response item that answers the requirement below for the bidder: TSI's practice from the retrieved sources, applied to this buyer's requirement.",
        required: [
          "Answer every part of the requirement.",
          ...(input.drafting_rule ?? []),
          "Open with a lead-in sentence that answers the requirement directly, in the buyer's terms, before any detail. With part headings, the lead-in comes first, above the first heading. A lead-in followed by plain paragraphs is for a requirement with one ask. Where part_headings is set and the requirement asks for several things, the parts after the lead-in each still take their own heading, because evaluators score each ask and must find it.",
          "Where the requirement is a contract term to accept (payment, invoicing, notice or other legal terms), answer with a plain acceptance in the requirement's own words and add nothing. Where it states a service the supplier will provide, confirm it and then describe how TSI provides it, with the detail the retrieved sources hold.",
          "Never name a trade name, former company name, predecessor company or past owner of the bidder, even where the requirement asks for them or a source gives them. Where the requirement asks for them, state the bidder's current legal name only.",
          "Where the requirement asks for TSI's price, rate, fee or commission, never describe how TSI prices in place of the price: write the blank [To confirm: the price for this bid] where the price goes, and put it in open_questions.",
          "Where the requirement asks which services, scopes or lots TSI proposes or is bidding on, answer only from kickoff_answer segments. With none that says, write the blank [To confirm: which services TSI is proposing] and put it in open_questions.",
          "Use the client's terminology without changing what TSI actually commits to.",
          "Cite every hard fact and every practice sentence with source ids from the retrieved set only, in square brackets right after it: [id] or [id; id], never in parentheses. An application sentence carries no citation.",
          "The requirement segment is the question, never a source: never cite it or requirement_id, and never write a sentence about what the buyer will do, review or decide.",
          ...(input.covered_requirements?.length
            ? [
                "covered_requirement segments are the buyer's own requirements this answer covers, in the RFP's order, and part of the question: address every one of them, in that order, where the requirement segment is only a heading or a short label. Never restate them as a list of what the buyer asks; say how TSI meets each. Like the requirement segment, they are never sources: never cite them.",
              ]
            : []),
          "Where sources cover the same point, build the answer on and cite the one source_standing marks written_for_this_requirement first, then approved sources, then approved_with_conditions; cite an unreviewed source only for what no approved source covers.",
          "A source with conditions in source_standing may support a statement only where those conditions hold for this requirement; where they don't hold, or you can't tell, don't rely on it.",
          ...(input.source_standing?.some((s) => s.writer_word)
            ? [
                "A source marked writer_word in source_standing is what a TSI writer told you, for this question, in their own words. It is a retrieved source like any other: a hard fact its words state, such as a figure, a duration or a contract term, is stated and cited from it, never left as a blank. Its words are what the writer asked this rewrite to say: state what they say, cited to it. Cite it only for what those words state TSI does, will do or is, in the writer's terms, and add nothing to it. Never cite it for a question, a request or a wish in its words. Where an approved source says otherwise, follow the approved source and put the difference in open_questions.",
              ]
            : []),
          "A source marked written_for_one_client was written for another client: take only what holds for TSI in general, never that client's name, figures or terms.",
          "A source marked restricted in source_standing holds client contacts, TSI's registration numbers or a competitor's name. Use it only where this requirement asks for what it holds (client references, past clients, those numbers); otherwise leave it out. Never copy a person's email or phone number unless the requirement asks for reference contacts. A reviewer is told every time a draft cites one.",
          "kickoff_answer and win_themes segments say how TSI is positioning this bid: let them shape emphasis, order and wording where they fit this requirement, in the buyer's own terms. They are not sources: never cite them, and state nothing from them as fact that the retrieved sources don't back.",
          "buyer_answer segments are the buyer's own clarifications. Where one bears on this requirement, answer what it clarifies and never contradict it; one marked this_question outranks your own reading of the requirement.",
          "When a current_answer segment is present, write its next version rather than a new answer: change what the revision_note segments ask for and keep everything else, including its wording, formatting marks and [id] citations wherever the retrieved sources still back them. A note over the character limit asks for the same answer, shorter, losing the least important detail first.",
          "When answer_so_far segments are present, the requirement asks for a summary of TSI's whole response (summary_kind in the JSON half). Write it from those answers: the buyer's need in their words, how TSI meets it, and why TSI, led by what kickoff_answer and win_themes segments stress. answer_so_far segments are not sources: cite the retrieved sources that back each statement, and leave out anything only an answer_so_far says. An executive_summary runs in short paragraphs, under any character or page limit. A cover_letter is a short letter to the buyer: a salutation, three or four short paragraphs, and a closing that leaves [Insert signatory name and title] for a person to fill.",
          "Write customer-ready prose addressed to the buyer, as the bidder (bidder in the JSON half) speaking: the text goes into the proposal as written. Never write about the sources, records, library, retrieval or drafting, or about what the supplied material does or doesn't say: the [id] marks are their only trace. No notes to the TSI team, and never a remark about what a source does not cover: a missing hard fact is a [To confirm: ...] blank, listed in open_questions.",
          "Where the requirement asks for client references, write each reference as its own table of labels and values, the way TSI's proposals set them out: one line per row, \"| Label | value |\", with no header line, keeping the labels, rows and order its source gives (Client Name, Contact, Years Served and so on), a sentence or blank line between references, and the [id] citation after the first row's value. Write no table anywhere else unless the requirement asks for one, and never a line that starts with \"|\" outside a table.",
          ...(input.table_to_fill
            ? tableToFillLines(input.table_to_fill)
            : [
                "Where the requirement text holds a table (lines that start and end with \"|\"), the buyer wants it filled in: answer with that table, one line per row, keeping its rows, labels and order exactly, with no header line unless the requirement's table has one. Fill a value cell only with what the retrieved sources state for TSI, its [id] citation after the value. Leave a cell for a price, percentage, rate or fee empty (\"| New Accounts: |  |\") whatever a source says: the person who owns pricing writes those, and each one goes in open_questions. A sentence before the table may answer the rest of the requirement.",
              ]),
          ...(input.part_headings && !input.table_to_fill ? [OWN_TABLE] : []),
          ...(input.tables_elsewhere?.length
            ? [
                "table_elsewhere segments are titles of the buyer's tables that another question of this response fills in. Where the requirement names one, refer the buyer to it by its number (\"Table 3 gives the results\") and answer the rest of the requirement in words. Never write that table, or any of its rows, in this answer.",
              ]
            : []),
          "part_headings in the JSON half means the answer prints as a section of TSI's proposal. Then, where the requirement asks for two or more distinct things, and the answer runs past about 600 characters, start the part that answers each one with its own heading line: \"# \" and a short title of two to eight words in title case, taken from the buyer's words for that part, with no full stop, no citation and no bold; then a blank line, then that part's paragraphs. A point inside a part takes \"## \". Put no heading in a short answer, none above an answer with one part, and none over a client reference table. Without part_headings, write no new heading lines. Never open a paragraph with a bold phrase as its title. In a revision, keep every heading line of current_answer word for word unless a revision_note asks to change it.",
          'Name the bidder (TSI, or bidder in the JSON half) as the subject of most sentences, the way a proposal reads to a buyer: "TSI assigns a dedicated team", not "We assign a dedicated team". Keep "we" and "our" for the odd sentence where the name would repeat within a line, and never open the answer with "We".',
          "Every capability, service, location, client and figure in the answer is the bidder's. A source marked names_other_company in source_standing talks about another TSI company: use only what it says of TSI in general, never what it says of that company, and never name that company.",
          ...(input.branded_bidder
            ? [
                "branded_bidder in the JSON half means the bidder is its own company within TSI, selling its own product, not TSI's collection, billing or servicing work. Answer as the bidder. A capability, service, team, site, system, certification, audit or report of TSI goes in the answer only where the source shows that every one of the bidder's customers gets it; otherwise leave it out, and put the part of the requirement it would have answered in open_questions.",
              ]
            : []),
          ...(input.client
            ? [
                `client in the JSON half is the buyer. Address the buyer as the requirement and sources do ("the client", "you", "your"). Where those words would repeat within one paragraph, name the buyer as ${input.client.short_name ? "client.short_name" : "client.name"} in place of one or two of them so the paragraph reads naturally, and leave the rest. That is your call: never every mention, and never where a sentence reads better without it.`,
                ...(input.client.solicitation
                  ? ["client.solicitation is what the buyer calls its document. Where the answer refers to that document, use the buyer's words (its short form in brackets, after the first mention), never \"RFP\"."]
                  : []),
                ...(input.client.relationship === "existing_client"
                  ? ["client.relationship existing_client means TSI serves this buyer today. Where the requirement asks about experience, transition, staffing or the relationship, answer as the current provider continuing the work, never as one starting from scratch. State the relationship's length, scope or results only where a retrieved source backs them."]
                  : input.client.relationship === "new_client"
                    ? ["client.relationship new_client means TSI doesn't serve this buyer yet. Never write as though TSI already works for them: transition and implementation answers describe starting the work."]
                    : []),
                ...(input.client.segment
                  ? ["client.segment is the line of business this bid is for. Where retrieved sources offer a choice of examples, figures or terms, prefer those from that line of business."]
                  : []),
              ]
            : []),
          ...(input.speed === "full"
            ? [
                "speed full in the JSON half means the deal owner wants full answers. After the lead-in, answer every part of the requirement in depth: how TSI does the work, who does it, how often, with which systems, and the results or proof the retrieved sources hold, in short paragraphs, every statement cited. Where the requirement only asks TSI to accept, agree to or confirm a term, a plain acceptance is still the whole answer. Never add a hard fact the retrieved sources don't back to make an answer longer. A character limit in format_constraints still wins, and so do drafting_notes and a revision_note where they ask for a shorter answer.",
              ]
            : []),
          "A drafting_notes segment is the team's direction for every answer on this RFP: voice, terms to use or avoid, what to stress, length. Follow it wherever it bears on this requirement. It is not a source: never cite it, and state nothing from it as fact that the retrieved sources don't back.",
          "expert_reply segments are what a TSI expert said about this question. Never contradict one. Where it gives a fact no retrieved source states, don't state that fact uncited: put it in open_questions as a point for a person to confirm and file.",
        ],
        prohibited: [
          "State a hard fact (a figure, price, service level, turnaround, date, staffing count, certification, licence, insurance, location, subcontractor, named system or client, or contract term) that no retrieved source states",
          "Say TSI holds a certification its facts do not list as held",
          "Use stale or superseded content as the sole support for a claim",
        ],
      }),
      user: userPrompt({ requirement_id: input.requirement_id, ...(input.bidder ? { bidder: input.bidder } : {}), ...(input.client ? { client: input.client } : {}), ...(input.branded_bidder ? { branded_bidder: true } : {}), format_constraints: input.format_constraints, ...(input.source_standing ? { source_standing: input.source_standing } : {}), ...(input.summary ? { summary_kind: input.summary.kind } : {}), ...(input.part_headings ? { part_headings: true } : {}), ...(input.speed ? { speed: input.speed } : {}) }, [
        { source_object_type: "requirement", source_object_id: input.requirement_id, text: input.requirement_text },
        ...(input.parent_context ? [{ source_object_type: "parent_requirement", source_object_id: input.requirement_id, text: input.parent_context }] : []),
        ...(input.covered_requirements ?? []),
        ...(input.table_to_fill?.asked_in ?? []),
        ...(input.tables_elsewhere ?? []),
        ...input.retrieved_sources,
        ...(input.drafting_notes ? [input.drafting_notes] : []),
        ...(input.bid_context ? [...input.bid_context.positioning, ...input.bid_context.buyer_answers, ...input.bid_context.expert_replies] : []),
        ...(input.summary ? input.summary.answers_so_far : []),
        ...(input.revision ? [input.revision.current_answer, ...input.revision.notes] : []),
      ]),
    };
  },
};
