import { and, asc, inArray, sql } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { changeOf, reverseChanges } from "@/lib/actions/undo-core";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { countGrouped } from "@/lib/format/count";
import type { AddTrust } from "./add-trust";
import { newBatchId } from "./bulk";
import { decidedIds, freshenCandidates, libraryInbox, writeDecision, type InboxCandidate } from "./inbox";
import { holdOf } from "./inbox-hold";
import { personDecided, undoneDecisionIds } from "./inbox-undo";

/**
 * D-566. Many From RFPs answers decided at once: all rejected, or all added (a `revise` answer as its entry's next
 * version, any other as a new entry). One batch id is the correlation id of every event, so the batch reads as one
 * act and its Undo takes it back. Add holds the answers a person should look at first and lists each with why; one
 * press on its row adds it anyway (`anyway`). `anyway` only skips this look: nothing refuses an add (D-621).
 */

export interface Held {
  id: string;
  why: string;
}

export type DecidedMany =
  | { ok: true; batch_id: string; changed: number; held: Held[]; already: number; message: string }
  | { ok: false; message: string; held: Held[] };

/** "from UCLA" when every picked answer is from one RFP, or nothing. */
function fromOne(cs: readonly InboxCandidate[]): string {
  const names = new Set(cs.map((c) => c.rfp_name));
  return names.size === 1 ? ` from ${[...names][0]}` : "";
}

function inReview(changed: number, approved: number): string {
  const rest = changed - approved;
  const ok = approved ? ` ${n(approved)} approved as sent, under your name.` : "";
  const wait = rest ? ` ${approved ? `${n(rest)} ${rest === 1 ? "is" : "are"}` : changed === 1 ? "It is" : "They are"} in To review.` : "";
  return ok + wait;
}

export async function decideCandidates(
  db: Db,
  input: { ids: readonly string[]; as: "add" | "reject"; note?: string; actor_id: string; via?: "app" | "ask"; anyway?: boolean; /** D-643: the new entries' trust, recorded in the same press. */ trust?: AddTrust; pressed?: boolean },
): Promise<DecidedMany> {
  const ids = [...new Set(input.ids)];
  if (!ids.length) return { ok: false, message: "Select at least one answer.", held: [] };
  // Add reads every picked answer against the library as it stands; Reject needs only the held match.
  if (input.as === "add") await freshenCandidates(db, ids);
  const picked = new Set(ids);
  const open = libraryInbox(db).open.filter((c) => picked.has(c.id));
  const batch_id = newBatchId();
  const held: Held[] = [];

  const done = db.transaction((tx) => {
    const t = txDb(tx);
    // One may have been decided while the matches were worked out.
    const decided = decidedIds(t);
    let added = 0;
    let saved = 0;
    let rejected = 0;
    let approved = 0;
    let already = ids.length - open.length;
    const went: InboxCandidate[] = [];
    for (const c of open) {
      if (decided.has(c.id)) {
        already++;
        continue;
      }
      if (input.as === "reject") {
        writeDecision(t, c, { as: "dismiss", note: input.note }, { batch_id, actor_id: input.actor_id, via: input.via });
        rejected++;
        went.push(c);
        continue;
      }
      const why = input.anyway ? null : holdOf(c);
      if (why) {
        held.push({ id: c.id, why });
        continue;
      }
      const update = c.kind === "revise" && !!c.match;
      const r = writeDecision(t, c, update ? { as: "update" } : { as: "new", trust: input.trust }, { batch_id, actor_id: input.actor_id, via: input.via, pressed: input.pressed });
      if (!r.ok) {
        held.push({ id: c.id, why: r.message });
        continue;
      }
      if (update) saved++;
      else added++;
      if (r.approved) approved++;
      went.push(c);
    }
    return { added, saved, rejected, approved, already, went };
  });

  const changed = done.added + done.saved + done.rejected;
  const tail = [
    held.length ? `${n(held.length)} ${held.length === 1 ? "needs" : "need"} a look first.` : "",
    done.already ? `${n(done.already)} ${done.already === 1 ? "was" : "were"} already decided.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  // Held answers are not a refusal: the page lists each with why, and one press adds it anyway.
  if (!changed && !held.length) return { ok: false, message: tail || "Nothing changed.", held };
  if (!changed) return { ok: true, batch_id, changed, held, already: done.already, message: tail };
  const head =
    input.as === "reject"
      ? `Rejected ${countGrouped(done.rejected, "answer")}${fromOne(done.went)}. ${done.rejected === 1 ? "It stays" : "They stay"} on the RFP.`
      : input.trust === "unreviewed" && !done.saved
        ? `Added ${n(done.added)} as unreviewed. Approve ${done.added === 1 ? "it" : "them"} on To review.`
        : `${[done.added ? `Added ${n(done.added)}` : "", done.saved ? `${done.added ? "saved" : "Saved"} ${n(done.saved)} as ${done.saved === 1 ? "a new version" : "new versions"}` : ""].filter(Boolean).join(" and ")}.${inReview(changed, done.approved)}`;
  return { ok: true, batch_id, changed, held, already: done.already, message: [head, tail].filter(Boolean).join(" ") };
}

const n = (x: number) => x.toLocaleString("en-US");

/** The decisions one From RFPs batch wrote, oldest first. */
function batchEvents(db: Db, batch_id: string): WorkflowEventRow[] {
  return db
    .select()
    .from(workflow_events)
    .where(and(inArray(workflow_events.event_type, ["content.candidate_dismissed", "content.candidate_replaced", "content.candidate_offered", "content.created", "content.edited"]), sql`json_extract(${workflow_events.metadata}, '$.from_rfps') = ${batch_id}`))
    .orderBy(asc(workflow_events.sequence))
    .all() as WorkflowEventRow[];
}

const titleOf = (e: WorkflowEventRow | undefined) => {
  const m = (e?.metadata ?? {}) as { title?: unknown };
  return typeof m.title === "string" ? `"${m.title}"` : "An answer";
};

/**
 * The page's Undo for one From RFPs batch. It takes back what it can and says, in one line, why the rest stays: Undo
 * never fails as a whole. Undo twice says it is already undone.
 */
export function undoCandidateBatch(db: Db, principal: Principal, input: { batch_id: string }): { ok: boolean; message: string; back: number; kept: number } {
  const events = batchEvents(db, input.batch_id);
  if (!events.length) return { ok: false, message: "Nothing in that change can be undone here.", back: 0, kept: 0 };
  const undone = undoneDecisionIds(db);
  const open = events.filter((e) => !undone.has(e.event_id));
  if (!open.length) return { ok: false, message: "That change was already undone.", back: 0, kept: 0 };
  const changes = new Map<string, WorkflowEventRow[]>();
  for (const e of [...open].reverse()) changes.set(changeOf(e), [...(changes.get(changeOf(e)) ?? []), e]);
  const done = db.transaction((tx) =>
    reverseChanges(tx, changes.values(), { principal, undoes_turn: input.batch_id, reason: "Undo in From RFPs put this back." }, { what: (es) => titleOf(es[0]), independent: true }),
  );
  if (open.some(readAgainEvent)) return readAgainUndone(db, open);
  const back = done.reversed.length;
  const kept = done.kept.length;
  const why = [...new Set(done.kept.map((k) => k.why.replace(/^“[^”]*” stays: /, "").replace(/\.$/, "")))];
  const rest = kept ? ` ${n(kept)} ${kept === 1 ? "stays" : "stay"}: ${why.join("; ")}.` : "";
  if (!back) return { ok: false, message: `Nothing came back.${rest}`, back, kept };
  return { ok: true, message: `Put back ${countGrouped(back, "answer")} in From RFPs.${rest}`, back, kept };
}

/** D-626: the events a read again wrote, which its Undo words in the read's own terms. */
const readAgainEvent = (e: WorkflowEventRow) => e.event_type === "content.candidate_replaced" || e.event_type === "content.candidate_offered";

/** "Undone. 2 answers brought back. 1 stays, since someone decided it." */
function readAgainUndone(db: Db, events: readonly WorkflowEventRow[]): { ok: boolean; message: string; back: number; kept: number } {
  const undone = undoneDecisionIds(db);
  const back = events.filter((e) => e.event_type !== "content.candidate_offered" && undone.has(e.event_id)).length;
  const candidate = (e: WorkflowEventRow) => String((e.metadata as { candidate?: unknown } | null)?.candidate ?? "");
  const kept = events.filter((e) => !undone.has(e.event_id) && personDecided(db, candidate(e))).length;
  const head = back ? `Undone. ${countGrouped(back, "answer")} brought back.` : "Undone.";
  const rest = kept ? ` ${n(kept)} ${kept === 1 ? "stays, since someone decided it" : "stay, since someone decided them"}.` : "";
  return { ok: true, message: `${head}${rest}`, back, kept };
}
