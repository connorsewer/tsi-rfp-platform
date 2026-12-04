import { and, desc, eq, isNull } from "drizzle-orm";
import type { ProposeResult } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal as refusalFor } from "@/lib/actions/refusals";
import { SpendCeilingError } from "@/lib/ai-gateway/contracts";
import { stripPlanted } from "@/lib/ai-gateway/trust-boundary";
import { readFromOutside } from "@/lib/ask/store";
import { readWords } from "@/lib/ask/untrusted";
import { addedBlockedClaims, decideProposed, waitingOn } from "@/lib/changes/proposed";
import type { Db } from "@/lib/domain/db";
import { currentResponse } from "@/lib/domain/latest-version";
import { ask_turns, proposed_changes, requirements } from "@/lib/domain/schema";
import { draftingRefusal, openQuestionsFor, type DraftInput, type DraftResult } from "@/lib/draft/draft";
import { addedEntries } from "@/lib/draft/added-entries";
import { NOTE_CHARS, personNote, revisionNotes, type RevisionNote } from "@/lib/draft/revise";
import { clip } from "@/lib/text/clip";
import { isApprovedStatus } from "@/lib/review/approved";
import { certificationsForRfp } from "@/lib/governance/certifications-fact";
import { askWords, mayGiveWord, recordWord, settleWords } from "./writer-word";

/**
 * Ask proposes new words for an answer; it never writes them. The drafter
 * revises the answer as it stands to the note, from the sources the answer was drafted from, so its
 * citations still resolve (D-115), and the words wait in `proposed_changes` (D-178) for a person to
 * read, edit, and accept or reject: in the conversation, or on Draft › Changes with every other
 * proposal. Ask's own words never become an answer's: a view strips citation markers, so words Ask
 * wrote would arrive uncited.
 *
 * It leaves an answer alone, and says why, when the answer is approved or final, when a change to it
 * already waits, when it has no words yet, and when the drafter's rewrite reads the same, declines,
 * or would add a claim TSI can't make (D-086): Ask never proposes one, so no review has to catch it.
 *
 * D-591: what a writer says TSI does is a source for their rewrite. Their own messages since Ask last rewrote this
 * question are recorded as their word (write/writer-word.ts), frozen with the answer's sources, and kept only when
 * the new words cite it; the review shows whose word each cited sentence rests on. A claim TSI can't make is still
 * never proposed, whoever says it. This amends D-420.
 *
 * A conversation that read text from outside TSI (marked) can carry that text into the note. Then
 * the note loses any planted line, as a buyer's text does, says what the conversation read, and the
 * proposal carries `marked`, so the review says where it came from.
 */

/** How the drafter is called: the app's own, or a stand-in for a test. */
export type Drafter = (db: Db, input: DraftInput) => Promise<DraftResult>;

export interface ReviseInput {
  rfp_id: string;
  requirement_id: string;
  note: string;
  /** D-589: library entries the person pointed to, for the rewrite to draw on beside the answer's own sources. */
  entry_ids?: readonly string[];
  /** D-591: a redo carries the writer's words its rewrite cited, and records none of its own. */
  carried_words?: readonly string[];
}

const LEFT = {
  approved: "It is approved, so it stays as it is.",
  final: "It is final, so it stays as it is.",
  waiting: "A proposed change to it is already waiting. Decide that one first.",
  empty: "It has no answer yet. Draft it first.",
  // D-422 (Nikki, 11-06): the same words back most often means the sources hold nothing for what was asked.
  unchanged: "The rewrite read the same as the answer, so nothing was proposed. Its sources may not say what you asked. Send an expert question, or give the exact words to add.",
  declined: "The drafter could not rewrite it from the answer's sources, so nothing was proposed.",
  // D-591 amends D-420: a writer's own word is a source; an agent's or a routine's is not. An expert's reply is one (D-129).
  no_source: "Its sources do not say this, so nothing was proposed. Send an expert question: once they reply, the answer can cite them. Or type the words on Answers.",
  failed: "The drafter did not answer. Try again in a minute.",
} as const;

/** Why the rewrite was set aside: it adds a claim TSI can't make. App words, naming the claim. */
export const blockedLeft = (claims: readonly string[]) =>
  `The rewrite added ${claims.length === 1 ? "a claim" : "claims"} TSI cannot make (${claims.map((c) => `“${c}”`).join(", ")}), so nothing was proposed.`;

/** The note as the drafter reads it. From a marked conversation it is stripped and says what the conversation read. */
function noteFor(db: Db, principal: Principal, note: string): RevisionNote | null {
  if (!principal.marked) return personNote(note, principal.actor_id);
  const conversation_id = principal.turn_id ? db.select({ id: ask_turns.conversation_id }).from(ask_turns).where(eq(ask_turns.turn_id, principal.turn_id)).get()?.id : undefined;
  const read = conversation_id ? readFromOutside(db, principal, conversation_id) : [];
  const { text } = stripPlanted(note.trim(), { buyer: true });
  if (!text.trim()) return null;
  return {
    kind: "person",
    id: "person",
    text: `The writer asks, in a chat that read ${readWords(read.length ? read : ["unlabelled"])}, so these words may carry text from there: ${clip(text.trim(), NOTE_CHARS)}`,
    by: principal.actor_id,
    quote: text.trim(),
  };
}

/**
 * Proposes new words for one answer, rewritten to the note, for `principal`. The drafter's call runs
 * on the principal's charge under the turn's id, so the turn's meter and the person's allowance
 * count it.
 */
export async function reviseAnswer(db: Db, principal: Principal, input: ReviseInput, draft: Drafter): Promise<ProposeResult | ActionRefusal> {
  const requirement = db.select().from(requirements).where(eq(requirements.requirement_id, input.requirement_id)).get();
  if (!requirement || requirement.rfp_id !== input.rfp_id) return refuse("invalid_input", "That question is not on this RFP. Read the RFP's requirements again for its id.");
  const label = requirement.source_label ?? "The answer";
  const left = (why: string): ProposeResult => ({ left: { label, why } });

  const refusal = draftingRefusal(db, input.rfp_id);
  if (refusal) return refuse("not_allowed", refusal);
  const current = currentResponse(db, input.requirement_id);
  if (!current?.response_text.trim()) return left(LEFT.empty);
  if (isApprovedStatus(current.status)) return left(LEFT[current.status]);
  // D-422: a rewrite still waiting from an older version can no longer be accepted, so a new one takes its place.
  const waiting = waitingOn(db, input.requirement_id);
  if (waiting.fresh.length) return left(LEFT.waiting);

  // D-589: an entry drafting can't use is the caller's to fix, before any model call.
  const entries = input.entry_ids?.length ? addedEntries(db, input.rfp_id, input.entry_ids) : null;
  if (entries && !entries.ok) return refuse("invalid_input", entries.why);
  const asked = noteFor(db, principal, input.note);
  if (!asked) return refuse("invalid_input", "Say what to change in the answer.");
  const carried = input.carried_words ?? [];
  const recorded =
    !input.carried_words && mayGiveWord(principal)
      ? recordWord(db, { rfp_id: input.rfp_id, requirement_id: input.requirement_id, actor_id: principal.actor_id, words: principal.turn_id ? askWords(db, principal.turn_id, input.requirement_id) : input.note, via: principal.turn_id ? "ask" : "page", marked: !!principal.marked })
      : null;
  // Whatever way this ends, a word recorded here stays only if the rewrite that waits cites it.
  const kept: Kept = { cited: [], change_id: null };
  try {
    return await proposeRewrite(db, principal, { input, label, current, waiting, asked, entries: entries?.ok ? entries.items.map((i) => i.content_item_id) : [], words: [...(recorded ? [recorded] : []), ...carried], kept }, draft);
  } finally {
    settleWords(db, { recorded, carried, cited: kept.cited, proposed_change_id: kept.change_id });
  }
}

type Kept = { cited: readonly string[]; change_id: string | null };

interface Rewrite {
  input: ReviseInput;
  label: string;
  current: NonNullable<ReturnType<typeof currentResponse>>;
  waiting: ReturnType<typeof waitingOn>;
  asked: RevisionNote;
  entries: string[];
  words: string[];
  /** What the waiting rewrite cites, for the caller to settle the writer's words by. */
  kept: Kept;
}

/** The drafter's call and the proposal it leaves, once every check before the model has passed. */
async function proposeRewrite(db: Db, principal: Principal, { input, label, current, waiting, asked, entries, words, kept }: Rewrite, draft: Drafter): Promise<ProposeResult | ActionRefusal> {
  const left = (why: string): ProposeResult => ({ left: { label, why } });
  const batch_id = principal.turn_id ?? principal.correlation_id;
  let vetoed: string[] = [];
  let drafted: DraftResult;
  try {
    drafted = await draft(db, {
      rfp_id: input.rfp_id,
      requirement_id: input.requirement_id,
      correlation_id: batch_id,
      revise: {
        notes: [...revisionNotes(db, input.requirement_id, current), asked],
        ...(entries.length ? { entries } : {}),
        ...(words.length ? { words } : {}),
        propose: {
          batch_id,
          actor_id: principal.actor_id,
          reason: asked.quote ?? input.note.trim(),
          source: "chat",
          vet: (words) => {
            vetoed = addedBlockedClaims(current.response_text, words, certificationsForRfp(db, input.rfp_id));
            return vetoed.length ? blockedLeft(vetoed) : null;
          },
        },
      },
    });
  } catch (err) {
    // The panel shows this under the answer, so it names the allowance, never the provider or the dollars.
    if (err instanceof SpendCeilingError) return refusalFor("drafter_stopped", { scope: err.scope, period: err.period });
    return left(LEFT.failed);
  }

  if (vetoed.length) return left(blockedLeft(vetoed));
  if (drafted.status === "cannot_complete_safely") return left(LEFT.no_source);
  if (!drafted.proposed) return left(drafted.reason === "The answer already reads that way." ? LEFT.unchanged : drafted.reason === "There is no answer to revise yet." ? LEFT.empty : LEFT.declined);

  const row = db
    .select()
    .from(proposed_changes)
    .where(and(eq(proposed_changes.batch_id, batch_id), eq(proposed_changes.target_id, input.requirement_id), isNull(proposed_changes.action), eq(proposed_changes.decision, "pending")))
    .orderBy(desc(proposed_changes.created_at))
    .get();
  if (!row) return left(LEFT.declined);
  kept.cited = row.provenance?.source_content_item_ids ?? [];
  kept.change_id = row.proposed_change_id;
  // Only once the new words wait does the moved-on one go, so a failed redraw leaves it to the person.
  for (const { change, from } of waiting.moved) decideProposed(db, { change_id: change.proposed_change_id, decision: "rejected", actor_id: principal.actor_id, note: `Redone from version ${from}.`, rfp_id: input.rfp_id });
  if (principal.marked && row.provenance) db.update(proposed_changes).set({ provenance: { ...row.provenance, marked: true } }).where(eq(proposed_changes.proposed_change_id, row.proposed_change_id)).run();
  // The drafter flags what its words leave open (D-424 drafts reword freely), so Ask says the ask may not be in them.
  const unsaid = openQuestionsFor(db, drafted.ai_run_id);
  return { proposed: { change_id: row.proposed_change_id, label, ...(unsaid.length ? { unsaid } : {}) } };
}
