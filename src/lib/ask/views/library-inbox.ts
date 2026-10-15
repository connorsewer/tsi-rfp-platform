import type { GovernanceFlag } from "@/lib/domain/schema";
import { factEdits } from "@/lib/facts/edits";
import { editProposals } from "@/lib/library/edit-proposals";
import { libraryInbox, type InboxCandidate } from "@/lib/library/inbox";
import { clipAtWord } from "@/lib/text/clip";
import { flagLine } from "@/lib/tsi/governance-map";
import { outside, type Outside } from "../untrusted";
import { defineView } from "../view";
import { entryWords } from "./library";

/** Answers the view lists, newest first; the rest are counted. */
const LIST_MAX = 50;
/** Each answer's words, cut at a word: the answer's own RFP or the Library has them whole. */
const TEXT_MAX = 400;

/**
 * Where a candidate's words came from. An answer approved on an RFP is TSI's; an expert's answer is
 * the expert's; a shipped proposal's rewording was read in from its file and nobody has reviewed
 * it, and its section heading came with it. The questions are the buyer's, and so is an expert
 * question's subject where it has no requirement: it was drafted from the buyer's question and can
 * quote it, as the Expert questions view reads it.
 */
function wordsOf(c: InboxCandidate) {
  const text = (s: string): string | Outside | null => (c.source === "sme_answer" ? outside("expert_reply", s) : c.source === "shipped_answer" ? outside("library_import", s) : s);
  const question = outside("buyer_file", c.question);
  const label = c.source === "shipped_answer" ? outside("library_import", c.label) : c.label;
  return { text, question, label };
}

/** A check as the reviewer packet says it: its chip's word and a plain sentence, never the engine's codes. */
export function flagOf(f: Pick<GovernanceFlag, "kind" | "verdict" | "claim_text" | "detail">, words: (s: string) => unknown) {
  const line = flagLine(f);
  return { flag: line.chip.label, verdict: f.verdict, claim: words(f.claim_text), detail: words(line.text) };
}

/**
 * Library › From RFPs (D-028): answers approved on RFPs, answers experts sent and shipped
 * rewordings offered back to the library, each with the entry it is closest to; above them, the
 * figures library answers state differently from the registry (D-123) and the edits people made
 * to an entry's words on more than one RFP. Nothing enters on its own. The buyers' questions, the
 * experts' answers, a shipped rewording, and an unreviewed import's title and words come back marked.
 */
export const libraryInboxView = defineView({
  route: "/content/inbox",
  title: "From RFPs",
  read: ({ db }) => {
    const { open, unread, in_library } = libraryInbox(db);
    const { proposals, swept_at } = editProposals(db);
    const facts = factEdits(db);
    return {
      waiting: { answers: open.length, figures: facts.reduce((n, g) => n + g.edits.length, 0), repeated_edits: proposals.length },
      // Approved answers already in the library word for word; the page doesn't list them.
      already_in_library: in_library,
      // Close matches only word overlap has read; "Read with Jev" reads them.
      not_read_by_jev: unread,
      figures_to_update: facts.map((g) => ({
        fact_id: g.fact_id,
        fact: g.label,
        registry: g.value_text,
        // The figures the facts check read out of the answers: numbers, with a unit word at most.
        stated: g.stated,
        edits: g.edits.map((e) => ({ id: e.id, entry: { id: e.content_item_id, title: entryWords(e.trust_status, e.title), trust: e.trust_status, version: e.version }, from: e.from, to: e.to })),
      })),
      repeated_edits: {
        compared_at: swept_at,
        edits: proposals.map((p) => ({
          id: p.id,
          entry: { id: p.content_item_id, title: entryWords(p.trust_status, p.title), trust: p.trust_status, version: p.version },
          from: entryWords(p.trust_status, p.from),
          // What people wrote in its place on their RFPs' answers.
          to: p.to,
          answers: p.answers,
          rfps: p.rfps,
          by: p.by,
          last_edit_at: p.last_edit_at,
          where: p.examples.map((x) => ({ rfp_id: x.rfp_id, rfp: x.rfp_name, question: x.label })),
        })),
      },
      answers: open.slice(0, LIST_MAX).map((c) => {
        const w = wordsOf(c);
        return {
          id: c.id,
          source: c.source,
          rfp_id: c.rfp_id,
          rfp: c.rfp_name,
          label: w.label,
          question: w.question,
          text: w.text(clipAtWord(c.text, TEXT_MAX)),
          characters: c.text.length,
          by: c.by,
          at: c.at,
          offer: c.kind === "revise" ? "update_entry" : "new_entry",
          closest: c.match ? { id: c.match.content_item_id, title: entryWords(c.match.trust_status, c.match.title), trust: c.match.trust_status, version: c.match.version, overlap: c.match.similarity, same_by_jev: c.match.same ?? null } : null,
          names_client: c.names_client,
          topics: c.domains,
          line_of_business: c.lob,
          // Claims these words make that can't go into the library as they stand.
          held_by: c.flags.map((f) => flagOf(f, w.text)),
        };
      }),
      more_answers: Math.max(0, open.length - LIST_MAX),
    };
  },
});
