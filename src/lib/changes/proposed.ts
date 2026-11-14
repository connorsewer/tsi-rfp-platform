import { randomUUID } from "node:crypto";
import { questionName } from "@/lib/rfp/source-label";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { ActionRefusalCode } from "@/lib/actions/refusal";
import { closedRefusal } from "@/lib/actions/refusals";
import type { Role } from "@/lib/auth/accounts";
import type { Db } from "@/lib/domain/db";
import type { PROPOSED_CHANGE_SOURCE } from "@/lib/domain/enums";
import { content_items, proposed_changes, requirements, response_items, rfp_opportunities, source_references, type ProposalProvenance } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { certificationCheck } from "@/lib/governance/certifications";
import { editContentItem } from "@/lib/library/edit";
import { editResponse, writeResponse } from "@/lib/review/states";
import { isClosed } from "@/lib/rfp/lifecycle";
import { changeOrder, unnumberedMarkers } from "@/lib/export/word-tags";
import { recordEvent } from "@/lib/domain/events";
import { keepFigures } from "@/lib/exhibits/figures";
import { acceptLineWords } from "@/lib/export/proposal/build";
import { fieldOfTarget } from "@/lib/export/proposal/word-fields";
import { headingOf, unreadableHeading } from "@/lib/text/rich";

/**
 * D-178. Every change a machine or a file proposes to an answer or a library entry waits here
 * for a person: a Word copy back, the RFP's drafting notes, the consistency pass, and later chat.
 * Nothing changes until a person accepts it, and they can edit the proposal first. Accepting
 * writes the next version on top of whatever is latest then, so nothing written meanwhile is lost.
 *
 * A row can also hold an act (a typed change): Ask's cards, made and pressed in
 * `lib/actions/cards.ts`. Everything here reads and decides text changes only, so a card never
 * shows up as an answer's redline and is never accepted as words.
 */

export type ChangeSource = (typeof PROPOSED_CHANGE_SOURCE)[number];

/**
 * D-505: a change read from a copy a person uploaded, from Word or from Excel. The person who
 * uploaded it is its actor, and Ask reads its words as outside text (AGENTS.md rule 6).
 */
export const fromUpload = (source: ChangeSource): boolean => source === "word" || source === "excel";
export type ProposedChange = typeof proposed_changes.$inferSelect;
export type TextChange = ProposedChange & { target_type: "response_item" | "content_item" | "proposal_field"; action: null };

const textOnly = isNull(proposed_changes.action);
/**
 * D-423: a best guess waits on its own answer, never in a list a person accepts in one press, and it
 * holds up no other pass: it is withdrawn when the answer moves on.
 */
const notGuess = ne(proposed_changes.source, "best_guess");

export interface Proposal {
  /** D-277: `proposal_field`, a line of the branded proposal (proposal/word-fields.ts); its target is `<rfp_id>:<field>`. */
  target_type: "response_item" | "content_item" | "proposal_field";
  target_id: string;
  base_version: number;
  base_text: string;
  current_version: number;
  proposed_text: string;
  reason?: string | null;
  authors?: string[];
  /** The model run that proposed it, and what its own version would have carried (notes). */
  ai_run_id?: string | null;
  provenance?: ProposalProvenance | null;
}

/** Records one batch of proposals. Returns its id; callers name the batch (a Word upload's id) or get a fresh one. */
export function propose(
  db: Db,
  input: { rfp_id: string | null; source: ChangeSource; actor_id: string; proposals: Proposal[]; batch_id?: string; now?: Date },
): string {
  const batch_id = input.batch_id ?? `changes-${randomUUID()}`;
  const created_at = (input.now ?? new Date()).toISOString();
  if (input.proposals.length === 0) return batch_id;
  db.transaction((tx) => {
    for (const p of input.proposals)
      tx.insert(proposed_changes)
        .values({ ...p, reason: p.reason ?? null, authors: p.authors ?? [], ai_run_id: p.ai_run_id ?? null, provenance: p.provenance ?? null, rfp_id: input.rfp_id, source: input.source, batch_id, created_by: input.actor_id, created_at })
        .run();
    // One event per call: a notes run proposes answer by answer, a Word upload or consistency pass all at once.
    recordEvent(tx, {
      correlation_id: fromUpload(input.source) ? `import-${batch_id}` : batch_id,
      rfp_id: input.rfp_id,
      event_type: "proposed_change.proposed",
      actor_type: fromUpload(input.source) ? "user" : "system",
      actor_id: input.actor_id,
      new_state: "pending",
      related_object_type: input.proposals.length === 1 ? input.proposals[0].target_type : null,
      related_object_id: input.proposals.length === 1 ? input.proposals[0].target_id : null,
      metadata: { source: input.source, batch_id, count: input.proposals.length, targets: input.proposals.map((p) => p.target_id) },
    });
  });
  return batch_id;
}

/** The proposal of these words for this item, decided or not: one still waiting first, else the newest. Where a file brought back twice says its edit already waits. */
export function earlierProposal(db: Db, target_id: string, text: string): Pick<ProposedChange, "proposed_change_id" | "batch_id" | "decision"> | null {
  return (
    db
      .select({ proposed_change_id: proposed_changes.proposed_change_id, batch_id: proposed_changes.batch_id, decision: proposed_changes.decision })
      .from(proposed_changes)
      .where(and(eq(proposed_changes.target_id, target_id), eq(proposed_changes.proposed_text, text)))
      .orderBy(sql`${proposed_changes.decision} = 'pending' desc`, desc(proposed_changes.created_at), desc(proposed_changes.proposed_change_id))
      .get() ?? null
  );
}

/** True when these words were already proposed for this item, decided or not: the same proposal never lists twice. */
export function proposedBefore(db: Db, target_id: string, text: string): boolean {
  return earlierProposal(db, target_id, text) !== null;
}

/** D-422: the passes that rewrite an answer from its sources, so a rewrite that moved on can be drawn again. */
// D-423: a best guess is drawn from one version too; it is written again on the latest, never redone from a note.
const REDRAWN: ReadonlySet<ChangeSource> = new Set<ChangeSource>(["chat", "notes", "consistency", "best_guess"]);

/**
 * D-422. The version a rewrite's answer has moved on to since the rewrite was proposed, or null. Its words were
 * drawn from the version before, so accepting them would undo the newer edits: it is redone from the new
 * version instead. A Word copy's changes keep accepting on top, since the person edited that copy themselves.
 */
export function movedOnRewrite(db: Db, change: Pick<ProposedChange, "source" | "target_type" | "target_id" | "base_version" | "action">): number | null {
  if (change.action !== null || change.target_type !== "response_item" || !REDRAWN.has(change.source)) return null;
  const latest = db.select({ v: response_items.version }).from(response_items).where(eq(response_items.requirement_id, change.target_id)).orderBy(desc(response_items.version)).get()?.v;
  return latest !== undefined && latest > change.base_version ? latest : null;
}

const currentWords = (db: Db, requirement_id: string) =>
  db.select({ t: response_items.response_text }).from(response_items).where(eq(response_items.requirement_id, requirement_id)).orderBy(desc(response_items.version)).get()?.t ?? null;

export { ANSWERS_PAGE, noRedo } from "./no-redo";

/** What a press on a moved-on rewrite says, naming the version it is redone from. */
export const redoFrom = (version: number) => `Version ${version} was saved after this rewrite was proposed, so accepting it would undo the newer edits. Redo it from version ${version}.`;

/**
 * D-422. The text changes still waiting on one answer, split into those a person can still accept and those
 * whose answer moved on since (each with the version it moved on to). A moved-on rewrite never blocks new words.
 */
export function waitingOn(db: Db, requirement_id: string): { fresh: ProposedChange[]; moved: Array<{ change: ProposedChange; from: number }> } {
  const rows = db.select().from(proposed_changes).where(and(eq(proposed_changes.target_id, requirement_id), eq(proposed_changes.decision, "pending"), textOnly, notGuess)).all();
  const fresh: ProposedChange[] = [];
  const moved: Array<{ change: ProposedChange; from: number }> = [];
  for (const change of rows) {
    const from = movedOnRewrite(db, change);
    if (from === null) fresh.push(change);
    else moved.push({ change, from });
  }
  return { fresh, moved };
}

/** Answers with a change still waiting, so a new pass leaves them alone until a person decides. */
export function pendingTargets(db: Db, target_ids: string[]): Set<string> {
  if (target_ids.length === 0) return new Set();
  return new Set(
    db
      .select({ id: proposed_changes.target_id })
      .from(proposed_changes)
      .where(and(inArray(proposed_changes.target_id, target_ids), eq(proposed_changes.decision, "pending"), textOnly, notGuess))
      .all()
      .map((r) => r.id),
  );
}

export function batch(db: Db, batch_id: string): TextChange[] {
  return db
    .select()
    .from(proposed_changes)
    .where(and(eq(proposed_changes.batch_id, batch_id), textOnly))
    .orderBy(asc(proposed_changes.created_at), asc(proposed_changes.proposed_change_id))
    .all() as TextChange[];
}

/** What still waits on an RFP, from every source, oldest batch first so a run reads in its own order. */
export function pendingFor(db: Db, rfp_id: string): TextChange[] {
  return db
    .select()
    .from(proposed_changes)
    .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.decision, "pending"), textOnly, notGuess))
    .orderBy(asc(proposed_changes.created_at), asc(proposed_changes.proposed_change_id))
    .all() as TextChange[];
}

/** An RFP's batches from one source, newest first, with how many still wait. */
export function batchesFor(db: Db, rfp_id: string, source: ChangeSource) {
  const rows = db
    .select({ batch_id: proposed_changes.batch_id, decision: proposed_changes.decision, created_at: proposed_changes.created_at, created_by: proposed_changes.created_by })
    .from(proposed_changes)
    .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.source, source), textOnly))
    .orderBy(desc(proposed_changes.created_at))
    .all();
  const out = new Map<string, { batch_id: string; created_at: string; created_by: string; total: number; pending: number }>();
  for (const r of rows) {
    const b = out.get(r.batch_id) ?? { batch_id: r.batch_id, created_at: r.created_at, created_by: r.created_by, total: 0, pending: 0 };
    b.total++;
    if (r.decision === "pending") b.pending++;
    out.set(r.batch_id, b);
  }
  return [...out.values()];
}

/** What a change changes, as its messages say it: an answer, an entry, or (D-277) a line of the proposal. */
function whatOf(change: Pick<ProposedChange, "target_type">): string {
  return change.target_type === "content_item" ? "entry" : change.target_type === "proposal_field" ? "line" : "answer";
}

/** A decision that names a version of the answer or entry nobody saved: it can't have been read. */
export const SEEN_UNKNOWN = (what: "answer" | "entry") => `That version of the ${what} was never saved, so it cannot be the one you read. Open it again before accepting.`;

/** A refusal inside the decide transaction: thrown so everything it wrote rolls back, then returned. */
class Refusal extends Error {
  constructor(
    message: string,
    readonly code?: "invalid_input" | "moved_on" | "stale_card",
  ) {
    super(message);
  }
}

/** The person deciding: their person and actor ids (either may own an entry) and their role. */
export interface Decider {
  ids: readonly string[];
  role: Role;
}

/** D-423. */
export const GUESS_MOVED_ON = "The answer changed since this best guess was written. Write a new best guess on the answer as it stands.";

export const OWNER_DECIDES = "This change was sent to the entry's owner. They, or a super admin, accept it.";

/**
 * Writer view W2: a change a writer sent from an answer to a library entry is the
 * entry owner's to accept, or a super admin's; the writer who sent it only asked. Every other change
 * is anyone's who can write. An entry with no owner is anyone's. The rule lives here so every path
 * that decides a change (the library page, an RFP's review, Ask's press) holds it the same way.
 */
export function mayDecide(db: Db, change: Pick<ProposedChange, "source" | "target_type" | "target_id">, who: Decider): boolean {
  if (change.source !== "writer" || change.target_type !== "content_item" || who.role === "super_admin") return true;
  const owner = db.select({ owner_id: content_items.owner_id }).from(content_items).where(eq(content_items.content_item_id, change.target_id)).get()?.owner_id ?? null;
  return !owner || who.ids.includes(owner);
}

const claimKey = (claim: string) => claim.replace(/[.\s]+$/, "").toLowerCase();

/**
 * D-086: a change never brings in a claim TSI may not make. The blocked claims (the certification
 * check, D3) that `words` carry and `base` does not, each once, as written. A claim the answer
 * already held is the approve gate's to stop, not the change's.
 */
export function addedBlockedClaims(base: string, words: string): string[] {
  const before = new Set(certificationCheck(base).filter((f) => f.verdict === "blocked").map((f) => claimKey(f.claim_text)));
  const out = new Map<string, string>();
  for (const f of certificationCheck(words)) if (f.verdict === "blocked" && !before.has(claimKey(f.claim_text)) && !out.has(claimKey(f.claim_text))) out.set(claimKey(f.claim_text), f.claim_text.replace(/[.\s]+$/, ""));
  return [...out.values()];
}

/**
 * D-425: a change never brings in a "# " line the reader takes for words, which is what a heading
 * that starts with a small word ("overview", from Word's Heading 1 or Ask) is stored as. The first
 * such line `words` add that `base` does not hold, as the one plain line that says what to change.
 */
export function addedUnreadableHeading(base: string, words: string): string | null {
  const before = new Set(base.split("\n").map((l) => l.trim()));
  for (const line of words.split("\n")) {
    const m = /^#{1,6}[ \t]+(\S.*)$/.exec(line.trim());
    if (!m || before.has(line.trim()) || headingOf(line.trim())) continue;
    return unreadableHeading(m[1]) ?? null;
  }
  return null;
}

export type DecisionInput = {
  change_id: string;
  decision: "accepted" | "rejected";
  edited_text?: string;
  seen_version?: number;
  /** D-204: "Accept and resolve". The act reads it itself; `pageDecision` never carries it to the record. */
  resolve?: boolean;
};

/**
 * The fields a page's decision may carry into `decideProposed`, picked one by one and checked: a
 * server action's types aren't enforced at runtime, so anything else a request carries (the note
 * an undo writes, `undoes_turn`) never reaches the record. Null when the
 * decision isn't one.
 */
export function pageDecision(input: unknown): DecisionInput | null {
  const i = (input ?? {}) as Record<string, unknown>;
  if (typeof i.change_id !== "string" || (i.decision !== "accepted" && i.decision !== "rejected")) return null;
  return {
    change_id: i.change_id,
    decision: i.decision,
    ...(typeof i.edited_text === "string" ? { edited_text: i.edited_text } : {}),
    ...(Number.isSafeInteger(i.seen_version) && (i.seen_version as number) >= 0 ? { seen_version: i.seen_version as number } : {}),
  };
}

export const blockedClaimMessage = (claims: readonly string[]) =>
  `This change adds ${claims.length === 1 ? "a claim" : `${claims.length} claims`} TSI cannot make: ${claims.map((c) => `“${c}”`).join(", ")}. Edit ${claims.length === 1 ? "it" : "them"} out before accepting, or reject the change.`;

/** A refusal's `code` says why for a caller that reads it (Ask's press); the message says it for a person. */
export type DecideResult =
  | { ok: true; message: string; version: number | null; target: Pick<TextChange, "target_type" | "target_id"> }
  | { ok: false; message: string; code?: Extract<ActionRefusalCode, "blocked_claim" | "invalid_input" | "moved_on" | "not_allowed" | "rfp_closed" | "stale_card"> };

/**
 * Accept or reject one change. `edited_text` is the person's own version of the proposal from
 * the preview; accepting saves it, and the record keeps both. A closed RFP takes no changes.
 */
export function decideProposed(
  db: Db,
  input: {
    change_id: string;
    decision: "accepted" | "rejected";
    actor_id: string;
    edited_text?: string | null;
    note?: string;
    /** The RFP the page is on; null for the library. */
    rfp_id?: string | null;
    /** The version the person read it against; accepting refuses when the answer has moved past it. */
    seen_version?: number;
    /** Who is deciding, for the owner rule (`mayDecide`). Every path a person decides on passes it. */
    who?: Decider;
    /** The Ask turn an Undo is taking back, when this rejection withdraws words it proposed. */
    undoes_turn?: string;
  },
): DecideResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to decide." };
  const change = db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, input.change_id)).get();
  if (!change || (input.rfp_id !== undefined && change.rfp_id !== input.rfp_id)) return { ok: false, message: "No such change.", code: "stale_card" };
  if (change.action !== null || change.target_type === "action") return { ok: false, message: "This change runs an act, so it is accepted from its card, not as words." };
  if (change.decision !== "pending") return { ok: false, message: `This change was already ${change.decision}.`, code: "stale_card" };
  if (input.who && !mayDecide(db, change, input.who)) return { ok: false, message: OWNER_DECIDES, code: "not_allowed" };
  // D-423: a best guess is kept only against the version it was written on; a newer one gets a new guess.
  if (input.decision === "accepted" && change.source === "best_guess" && change.target_type === "response_item") {
    const now = db.select({ v: response_items.version }).from(response_items).where(eq(response_items.requirement_id, change.target_id)).orderBy(desc(response_items.version)).get()?.v ?? 0;
    if (now !== change.base_version) return { ok: false, message: GUESS_MOVED_ON, code: "moved_on" };
  }
  if (change.rfp_id) {
    const rfp = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, change.rfp_id)).get();
    if (rfp && isClosed(rfp.s)) return { ok: false, message: closedRefusal(rfp.s).message, code: "rfp_closed" };
  }
  const target_type = change.target_type;
  // The preview shows citations as [S1]; the edit goes back to the ids they stand for.
  const typed = input.edited_text?.trim() ? unnumberedMarkers(input.edited_text.trim(), changeOrder(change.base_text, change.proposed_text)) : null;
  const edited = typed && typed !== change.proposed_text.trim() ? typed : null;
  const words = edited ?? change.proposed_text;
  if (input.decision === "accepted") {
    // An answer that already reads these words takes the accept without a new version, below.
    const moved = movedOnRewrite(db, change);
    const now = moved === null ? null : currentWords(db, change.target_id);
    if (moved !== null && now?.trim() !== words.trim()) return { ok: false, message: redoFrom(moved), code: "moved_on" };
    const blocked = addedBlockedClaims(change.base_text, words);
    if (blocked.length) return { ok: false, message: blockedClaimMessage(blocked), code: "blocked_claim" };
    const heading = addedUnreadableHeading(change.base_text, words);
    if (heading) return { ok: false, message: heading, code: "invalid_input" };
  }
  // An uploaded copy's batch reads on the timeline with its upload.
  const correlation_id = fromUpload(change.source) ? `import-${change.batch_id}` : change.batch_id;

  // The version, the decision and its event land together; a second press finds it decided and changes nothing.
  let outcome: { version: number | null; already: boolean };
  try {
    outcome = db.transaction((tx) => {
      const t = txDb(tx);
      // `seen_version` is the version the person read the change against. Anything newer means
      // someone saved meanwhile: they read it again first (a moved-on card sends the newer one).
      // A version past the latest was never read: nothing saved has it, so it vouches for nothing.
      // An answer or entry that is gone is refused below, as it always was.
      if (input.decision === "accepted" && input.seen_version !== undefined && change.target_type !== "proposal_field") {
        const latest =
          change.target_type === "response_item"
            ? t.select({ v: response_items.version }).from(response_items).where(eq(response_items.requirement_id, change.target_id)).orderBy(desc(response_items.version)).get()?.v
            : t.select({ v: content_items.version }).from(content_items).where(eq(content_items.content_item_id, change.target_id)).get()?.v;
        const what = change.target_type === "content_item" ? "entry" : "answer";
        if ((latest ?? 0) > input.seen_version) throw new Refusal(`The ${what} changed since you opened this. Read it again before accepting.`, "moved_on");
        if (latest !== undefined && latest < input.seen_version) throw new Refusal(SEEN_UNKNOWN(what), "invalid_input");
      }
      const claimed = t
        .update(proposed_changes)
        .set({ decision: input.decision, decided_by: input.actor_id, decided_at: new Date().toISOString(), edited_text: edited, note: input.note?.trim() || null })
        .where(and(eq(proposed_changes.proposed_change_id, change.proposed_change_id), eq(proposed_changes.decision, "pending")))
        .run();
      if (claimed.changes === 0) throw new Refusal("This change was already decided.", "stale_card");

      let version: number | null = null;
      let already = false;
      if (input.decision === "accepted") {
        if (change.target_type === "proposal_field") {
          // D-277: a line of the branded proposal, saved on Draft › Proposal as this person's words.
          const line = fieldOfTarget(change.target_id);
          if (!line || line.rfp_id !== change.rfp_id) throw new Refusal("That line is not on this RFP's proposal.", "stale_card");
          const r = acceptLineWords(t, { rfp_id: line.rfp_id, field: line.field, words, actor_id: input.actor_id, seen: input.seen_version });
          if (!r.ok) throw new Refusal(r.message, r.code);
          already = r.already;
        } else if (change.target_type === "response_item") {
          const latest = t.select().from(response_items).where(eq(response_items.requirement_id, change.target_id)).orderBy(desc(response_items.version)).get();
          // D-233: proposed words carry no graphics; the answer's stay after the same paragraph.
          const kept = latest ? keepFigures(latest.response_text, words) : words;
          if (latest?.response_text === kept) {
            // Nothing to write, and nothing left to decide: it no longer holds up the next pass.
            version = latest.version;
            already = true;
          } else {
            const req = t.select({ rfp_id: requirements.rfp_id }).from(requirements).where(eq(requirements.requirement_id, change.target_id)).get();
            const r = latest
              ? editResponse(t, { response_item_id: latest.response_item_id, response_text: kept, actor_id: input.actor_id, correlation_id })
              : writeResponse(t, { rfp_id: req?.rfp_id ?? "", requirement_id: change.target_id, response_text: words, actor_id: input.actor_id });
            if (!r.ok) throw new Refusal(r.error);
            version = r.response_item.version;
            carryProvenance(t, change, r.response_item.response_item_id, !!edited);
          }
        } else {
          const item = t.select({ body: content_items.content_text_or_reference, version: content_items.version }).from(content_items).where(eq(content_items.content_item_id, change.target_id)).get();
          if (!item) throw new Refusal("That library entry is gone.", "stale_card");
          if (item.body === words) {
            version = item.version;
            already = true;
          } else {
            // `db`, not `t`: the edit reindexes search through the raw client. One connection, so it
            // still lands inside this transaction (its own becomes a savepoint).
            const r = editContentItem(db, {
              content_item_id: change.target_id,
              body: words,
              actor_id: input.actor_id,
              via: fromUpload(change.source) ? "document_import" : "app",
              note: [fromUpload(change.source) ? "From an uploaded copy" : change.reason, change.authors.length ? `tracked by ${change.authors.join(", ")}` : null].filter(Boolean).join(", ") || undefined,
              related_object_id: change.batch_id,
            });
            if (!r.ok) throw new Refusal(r.message);
            version = r.version;
          }
        }
        t.update(proposed_changes).set({ result_version: version }).where(eq(proposed_changes.proposed_change_id, change.proposed_change_id)).run();
      }
      recordEvent(t, {
        correlation_id,
        rfp_id: change.rfp_id,
        event_type: input.decision === "accepted" ? "proposed_change.accepted" : "proposed_change.rejected",
        actor_type: "user",
        actor_id: input.actor_id,
        previous_state: "pending",
        new_state: input.decision,
        reason: input.note?.trim() || change.reason,
        related_object_type: change.target_type,
        related_object_id: change.target_id,
        metadata: { source: change.source, batch_id: change.batch_id, base_version: change.base_version, result_version: version, edited: !!edited, authors: change.authors, ...(already ? { already: true } : {}), ...(input.undoes_turn ? { undoes_turn: input.undoes_turn } : {}) },
      });
      return { version, already };
    });
  } catch (err) {
    if (err instanceof Refusal) return { ok: false, message: err.message, ...(err.code ? { code: err.code } : {}) };
    throw err;
  }
  const { version, already } = outcome;
  const what = whatOf(change);
  const line = change.target_type === "proposal_field";
  return {
    ok: true,
    message:
      input.decision === "rejected"
        ? `Rejected. The ${what} stays as it was.`
        : already
          ? `The ${what} already reads this way, so nothing was saved.`
          : line
            ? `Saved on Draft › Proposal${edited ? " with your edits" : ""}.`
            : `Saved ${change.target_type === "response_item" ? `${questionName(db, change.target_id) ?? "the answer"} ` : ""}as version ${version}${edited ? " with your edits" : ""}.`,
    version,
    target: { target_type, target_id: change.target_id },
  };
}

/**
 * The proposing run's trail onto the version just written: the run, its frozen set and the
 * sources it cited, so provenance and the citation checks read it like the drafter's own. The
 * claims graded the proposed words; an edit changes them, so the sentence check reads it fresh.
 */
function carryProvenance(db: Db, change: ProposedChange, response_item_id: string, edited: boolean) {
  const p = change.provenance;
  if (!change.ai_run_id && !p) return;
  const captured_at = new Date().toISOString();
  const refIds = (p?.sources ?? []).map(
    (source) => db.insert(source_references).values({ ...source, locator_type: "whole_document", evidence_text: null, captured_at, captured_by: "changes.decideProposed" }).returning().get().source_reference_id,
  );
  db.update(response_items)
    .set({
      ai_run_id: change.ai_run_id,
      ...(p
        ? {
            retrieval_snapshot_id: p.retrieval_snapshot_id,
            source_content_item_ids: p.source_content_item_ids,
            source_reference_ids: refIds,
            unsupported_inferences: p.unsupported_inferences,
            ...(edited ? {} : { claims: p.claims }),
          }
        : {}),
    })
    .where(eq(response_items.response_item_id, response_item_id))
    .run();
}
