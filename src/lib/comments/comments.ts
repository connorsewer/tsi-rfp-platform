import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import { answer_comments, people, requirements, response_items } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { monthDayTime } from "@/lib/format/date";
import { peopleNames } from "@/lib/people/roster";
import { labelFixer } from "@/lib/rfp/source-label";
import { actorName } from "@/lib/shell/people";
import { stripMarkers } from "@/lib/write/citations";
import { findQuote, quoteKey } from "./anchor";
import { COMMENT_MAX, QUOTE_MAX } from "./limits";

/**
 * D-204: comments on an answer's words, in the app. A thread is a root and flat replies; it stays
 * on its question until a person resolves it. Every act writes its row and one event through the
 * act's own principal, so the record says who and how. Nobody edits another person's words, and
 * nothing is deleted: an edit keeps the earlier words, a withdrawal hides the row.
 */

export { COMMENT_MAX, QUOTE_MAX } from "./limits";

export type Said = { ok: true; message: string; comment_id?: string } | { ok: false; message: string };

type Row = typeof answer_comments.$inferSelect;

const no = (message: string): Said => ({ ok: false, message });

/** The words a person typed, or why they can't be saved. */
function bodyOf(raw: string): string | Said {
  const body = raw.trim();
  if (!body) return no("Write the comment first.");
  if (body.length > COMMENT_MAX) return no(`Keep a comment under ${COMMENT_MAX.toLocaleString("en-US")} characters.`);
  return body;
}

/** What the question is called on its pages: "3.3.1". */
export function labelOf(db: Db, rfp_id: string, requirement_id: string): string {
  const r = db.select({ label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
  return r ? (labelFixer(db, rfp_id)(r.label) ?? `#${r.ordinal + 1}`) : "the answer";
}

/** The person's name as People has it, for the row: it stays readable when a comment travels to Word. */
function nameOf(db: Db, principal: Principal): string {
  return db.select({ name: people.name }).from(people).where(eq(people.person_id, principal.person_id)).get()?.name ?? actorName(principal.actor_id);
}

const rootOf = (db: Db, rfp_id: string, thread_id: string): Row | undefined =>
  db
    .select()
    .from(answer_comments)
    .where(and(eq(answer_comments.rfp_id, rfp_id), eq(answer_comments.comment_id, thread_id), eq(answer_comments.thread_id, thread_id)))
    .get();

/** Who resolved a thread, when and with what note, as it stood before something opened it again. */
export const wasResolved = (root: Pick<Row, "resolved_by" | "resolved_at" | "resolved_note">) => ({ by: root.resolved_by, at: root.resolved_at, note: root.resolved_note });

const threadRows = (db: Db, thread_id: string): Row[] => db.select().from(answer_comments).where(eq(answer_comments.thread_id, thread_id)).orderBy(asc(answer_comments.ordinal)).all();

/**
 * A new thread on a question's answer. With `quote`, it is on those words of the version
 * `response_item_id` holds, and refused when they aren't there; without, it is on the whole answer.
 */
export function addComment(
  db: Db,
  principal: Principal,
  input: { rfp_id: string; requirement_id: string; response_item_id?: string | null; quote?: string | null; body: string; for_person_id?: string | null },
): Said {
  const body = bodyOf(input.body);
  if (typeof body !== "string") return body;
  // "For" offers everyone on People, signed in or not: an expert reads it on their review link.
  const forPerson = input.for_person_id ? db.select({ id: people.person_id, name: people.name }).from(people).where(eq(people.person_id, input.for_person_id)).get() : null;
  if (input.for_person_id && !forPerson) return no("That person is not on People any more. Choose someone else.");
  const q = db.select({ id: requirements.requirement_id }).from(requirements).where(and(eq(requirements.rfp_id, input.rfp_id), eq(requirements.requirement_id, input.requirement_id))).get();
  if (!q) return no("That question is not on this RFP any more.");
  const quote = (input.quote ?? "").replace(/\s+/g, " ").trim().slice(0, QUOTE_MAX);
  let anchor: { version: number | null; start: number | null } = { version: null, start: null };
  if (input.response_item_id) {
    const item = db
      .select({ version: response_items.version, text: response_items.response_text })
      .from(response_items)
      .where(and(eq(response_items.response_item_id, input.response_item_id), eq(response_items.requirement_id, input.requirement_id)))
      .get();
    if (!item) return no("That version of the answer is not here any more. Open the page again.");
    anchor = { version: item.version, start: null };
    if (quote) {
      if (quoteKey(quote).length < 2) return no("Select a few more words to comment on.");
      const found = findQuote(item.text, quote);
      if (!found) return no("Those words are not in the answer any more. Select them again.");
      anchor.start = found.start;
    }
  } else if (quote) {
    return no("Say which version of the answer those words are in.");
  }
  const label = labelOf(db, input.rfp_id, input.requirement_id);
  const comment_id = crypto.randomUUID();
  db.transaction((tx) => {
    const t = txDb(tx);
    t.insert(answer_comments)
      .values({
        comment_id,
        rfp_id: input.rfp_id,
        requirement_id: input.requirement_id,
        thread_id: comment_id,
        ordinal: 0,
        anchor_version: anchor.version,
        anchor_quote: quote,
        anchor_start: anchor.start,
        body,
        author_id: principal.actor_id,
        author_name: nameOf(t, principal),
        via: principal.via === "ask" ? "ask" : "app",
        for_person_id: forPerson?.id ?? null,
      })
      .run();
    appendEvent(t, principal, {
      rfp_id: input.rfp_id,
      event_type: "comment.added",
      related_object_type: "answer_comment",
      related_object_id: comment_id,
      metadata: { requirement_id: input.requirement_id, label, on_words: quote !== "", anchor_version: anchor.version, chars: body.length, ...(forPerson ? { for_person_id: forPerson.id } : {}) },
    });
  });
  return { ok: true, message: forPerson ? `Commented on ${label} for ${forPerson.name}.` : `Commented on ${label}.`, comment_id };
}

/** A reply at the end of a thread. A reply is new work, so a resolved thread opens again. */
export function replyToThread(db: Db, principal: Principal, input: { rfp_id: string; thread_id: string; body: string }): Said {
  const body = bodyOf(input.body);
  if (typeof body !== "string") return body;
  const root = rootOf(db, input.rfp_id, input.thread_id);
  if (!root || root.withdrawn_at) return no("That comment is not here any more. Reload to see the comments.");
  const label = labelOf(db, input.rfp_id, root.requirement_id);
  const comment_id = crypto.randomUUID();
  const reopens = root.state === "resolved";
  db.transaction((tx) => {
    const t = txDb(tx);
    const next = (t.select({ n: sql<number>`max(${answer_comments.ordinal})` }).from(answer_comments).where(eq(answer_comments.thread_id, root.thread_id)).get()?.n ?? 0) + 1;
    t.insert(answer_comments)
      .values({
        comment_id,
        rfp_id: root.rfp_id,
        requirement_id: root.requirement_id,
        thread_id: root.thread_id,
        ordinal: next,
        body,
        author_id: principal.actor_id,
        author_name: nameOf(t, principal),
        via: principal.via === "ask" ? "ask" : "app",
      })
      .run();
    if (reopens) t.update(answer_comments).set({ state: "open", resolved_by: null, resolved_at: null, resolved_note: null }).where(eq(answer_comments.comment_id, root.comment_id)).run();
    appendEvent(t, principal, {
      rfp_id: root.rfp_id,
      event_type: "comment.replied",
      related_object_type: "answer_comment",
      related_object_id: comment_id,
      // A reply that opens the thread keeps who had resolved it, so Undo this turn can put that back (D-211).
      metadata: { requirement_id: root.requirement_id, label, thread_id: root.thread_id, chars: body.length, ...(reopens ? { reopened: true, was_resolved: wasResolved(root) } : {}) },
    });
  });
  return { ok: true, message: reopens ? `Replied on ${label} and opened the thread again.` : `Replied on ${label}.`, comment_id };
}

/** A person's own words, rewritten. The earlier words stay in the row's history and the event's. */
export function editComment(db: Db, principal: Principal, input: { rfp_id: string; comment_id: string; body: string }): Said {
  const body = bodyOf(input.body);
  if (typeof body !== "string") return body;
  const row = db.select().from(answer_comments).where(and(eq(answer_comments.rfp_id, input.rfp_id), eq(answer_comments.comment_id, input.comment_id))).get();
  if (!row || row.withdrawn_at) return no("That comment is not here any more. Reload to see the comments.");
  if (row.author_id !== principal.actor_id) return no("Only the person who wrote a comment changes its words. Reply instead.");
  if (row.body === body) return no("Those are the words it already has.");
  const at = new Date().toISOString();
  db.transaction((tx) => {
    const t = txDb(tx);
    t.update(answer_comments)
      .set({ body, history: [...row.history, { body: row.body, by: principal.actor_id, at }] })
      .where(eq(answer_comments.comment_id, row.comment_id))
      .run();
    appendEvent(t, principal, {
      rfp_id: row.rfp_id,
      event_type: "comment.edited",
      related_object_type: "answer_comment",
      related_object_id: row.comment_id,
      previous_state: row.body,
      new_state: body,
      metadata: { requirement_id: row.requirement_id, label: labelOf(t, row.rfp_id, row.requirement_id), thread_id: row.thread_id },
    });
  });
  return { ok: true, message: "Saved the new words." };
}

/** Resolve says the thread is settled. It says nothing about the words; Ask resolves only as the person, and Undo this turn takes it back (D-211). */
export function resolveThread(db: Db, principal: Principal, input: { rfp_id: string; thread_id: string }): Said {
  const root = rootOf(db, input.rfp_id, input.thread_id);
  if (!root || root.withdrawn_at) return no("That comment is not here any more. Reload to see the comments.");
  if (root.state === "resolved") return no("Someone resolved it already.");
  const label = labelOf(db, input.rfp_id, root.requirement_id);
  db.transaction((tx) => {
    const t = txDb(tx);
    t.update(answer_comments).set({ state: "resolved", resolved_by: principal.actor_id, resolved_at: new Date().toISOString(), resolved_note: null }).where(eq(answer_comments.comment_id, root.comment_id)).run();
    appendEvent(t, principal, {
      rfp_id: root.rfp_id,
      event_type: "comment.resolved",
      related_object_type: "answer_comment",
      related_object_id: root.comment_id,
      previous_state: "open",
      new_state: "resolved",
      metadata: { requirement_id: root.requirement_id, label, thread_id: root.thread_id },
    });
  });
  return { ok: true, message: `Resolved the comment on ${label}.` };
}

export function reopenThread(db: Db, principal: Principal, input: { rfp_id: string; thread_id: string }): Said {
  const root = rootOf(db, input.rfp_id, input.thread_id);
  if (!root || root.withdrawn_at) return no("That comment is not here any more. Reload to see the comments.");
  if (root.state === "open") return no("It is open already.");
  const label = labelOf(db, input.rfp_id, root.requirement_id);
  db.transaction((tx) => {
    const t = txDb(tx);
    t.update(answer_comments).set({ state: "open", resolved_by: null, resolved_at: null, resolved_note: null }).where(eq(answer_comments.comment_id, root.comment_id)).run();
    appendEvent(t, principal, {
      rfp_id: root.rfp_id,
      event_type: "comment.reopened",
      related_object_type: "answer_comment",
      related_object_id: root.comment_id,
      previous_state: "resolved",
      new_state: "open",
      metadata: { requirement_id: root.requirement_id, label, thread_id: root.thread_id, was_resolved: wasResolved(root) },
    });
  });
  return { ok: true, message: `Opened the comment on ${label} again.` };
}

/**
 * A person takes back their own comment while nobody has answered it: a root with no replies, or
 * the last reply of a thread. The row stays, hidden, and the event says so. Once answered, a thread
 * is resolved, not withdrawn.
 */
export function withdrawComment(db: Db, principal: Principal, input: { rfp_id: string; comment_id: string }): Said {
  const row = db.select().from(answer_comments).where(and(eq(answer_comments.rfp_id, input.rfp_id), eq(answer_comments.comment_id, input.comment_id))).get();
  if (!row || row.withdrawn_at) return no("That comment is not here any more. Reload to see the comments.");
  if (row.author_id !== principal.actor_id) return no("Only the person who wrote a comment withdraws it.");
  const after = threadRows(db, row.thread_id).filter((r) => !r.withdrawn_at && r.ordinal > row.ordinal);
  if (after.length) return no("Someone has replied, so it stays. Resolve the thread instead.");
  db.transaction((tx) => {
    const t = txDb(tx);
    t.update(answer_comments).set({ withdrawn_at: new Date().toISOString() }).where(eq(answer_comments.comment_id, row.comment_id)).run();
    appendEvent(t, principal, {
      rfp_id: row.rfp_id,
      event_type: "comment.withdrawn",
      related_object_type: "answer_comment",
      related_object_id: row.comment_id,
      metadata: { requirement_id: row.requirement_id, label: labelOf(t, row.rfp_id, row.requirement_id), thread_id: row.thread_id },
    });
  });
  return { ok: true, message: "Withdrew your comment." };
}

/** One comment in a thread, as a page draws it. */
export interface CommentView {
  comment_id: string;
  author: string;
  /** Written by the person reading: they may change its words, or withdraw it while nobody has answered. */
  mine: boolean;
  /** Words from outside TSI's app (a Word file, a review link): drawn in the outside-words mark. */
  outside: boolean;
  via: "app" | "word" | "review_link" | "ask";
  at: string;
  when: string;
  body: string;
  edited: boolean;
  /** The person may withdraw it now. */
  withdrawable: boolean;
}

/** A thread as a page draws it: on which words, whether they are still there, its comments and its state. */
export interface ThreadView {
  thread_id: string;
  requirement_id: string;
  /** The words it was written on; empty for the whole answer. */
  quote: string;
  /** The words as they stand in the latest version, to mark; null when on the whole answer or gone. */
  words: string | null;
  /** Where in the latest words they begin, for text order; null sorts last. */
  at: number | null;
  /** The words went away: "Was on “within 30 days”, changed in version 4." */
  was: string | null;
  for_name: string | null;
  /** It asks something of the person reading: their move, in the blue that means so. */
  for_me: boolean;
  resolved: { by: string; when: string; note: string | null } | null;
  comments: CommentView[];
}

const clipped = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** "Was on “…”, changed in version 4": the first version after the quote's own that lacks it. */
function wasLine(versions: ReadonlyArray<{ version: number; text: string }>, quote: string, from: number | null): string {
  const changed = versions.find((v) => v.version > (from ?? 0) && !findQuote(v.text, quote));
  return `Was on “${clipped(quote)}”${changed ? `, changed in version ${changed.version}` : ""}.`;
}

/**
 * Every thread on an RFP's answers that isn't withdrawn, by question, open ones in the order
 * their words come in the answer, then the resolved. `viewer`: the reader's People id and actor id.
 */
export function threadsByQuestion(db: Db, rfp_id: string, viewer: readonly string[], opts: { requirement_ids?: readonly string[] } = {}): Map<string, ThreadView[]> {
  const where = opts.requirement_ids
    ? and(eq(answer_comments.rfp_id, rfp_id), isNull(answer_comments.withdrawn_at), inArray(answer_comments.requirement_id, [...opts.requirement_ids]))
    : and(eq(answer_comments.rfp_id, rfp_id), isNull(answer_comments.withdrawn_at));
  const rows = db.select().from(answer_comments).where(where).orderBy(asc(answer_comments.created_at), asc(answer_comments.ordinal)).all();
  const out = new Map<string, ThreadView[]>();
  if (!rows.length) return out;
  const roster = peopleNames(db);
  // A person at the app reads under their name on People now; a name from Word stays as typed (D-204).
  const author = (r: Row) => ((r.via === "app" || r.via === "ask") && r.author_id ? actorName(r.author_id, roster) : r.author_name);
  const reqs = [...new Set(rows.map((r) => r.requirement_id))];
  const versions = new Map<string, Array<{ version: number; text: string }>>();
  for (const v of db
    .select({ requirement_id: response_items.requirement_id, version: response_items.version, text: response_items.response_text })
    .from(response_items)
    .where(and(eq(response_items.rfp_id, rfp_id), inArray(response_items.requirement_id, reqs)))
    .orderBy(asc(response_items.version))
    .all())
    versions.set(v.requirement_id, [...(versions.get(v.requirement_id) ?? []), { version: v.version, text: v.text }]);

  const byThread = new Map<string, Row[]>();
  for (const r of rows) byThread.set(r.thread_id, [...(byThread.get(r.thread_id) ?? []), r]);
  for (const [thread_id, list] of byThread) {
    const root = list.find((r) => r.comment_id === thread_id);
    // A withdrawn root takes its thread with it; it had no replies when it went.
    if (!root) continue;
    const latest = versions.get(root.requirement_id)?.at(-1) ?? null;
    const found = root.anchor_quote && latest ? findQuote(latest.text, root.anchor_quote, root.anchor_start) : null;
    const comments = list.sort((a, b) => a.ordinal - b.ordinal);
    const last = comments.at(-1)!;
    const view: ThreadView = {
      thread_id,
      requirement_id: root.requirement_id,
      quote: root.anchor_quote,
      words: found ? stripMarkers(found.words) : null,
      at: found ? found.start : null,
      was: root.anchor_quote && !found ? wasLine(versions.get(root.requirement_id) ?? [], root.anchor_quote, root.anchor_version) : null,
      for_name: root.for_person_id ? (roster.get(root.for_person_id) ?? null) : null,
      for_me: !!root.for_person_id && viewer.includes(root.for_person_id),
      resolved:
        root.state === "resolved" && root.resolved_at
          ? { by: root.resolved_by ? actorName(root.resolved_by, roster) : "Someone", when: monthDayTime(root.resolved_at), note: root.resolved_note }
          : null,
      comments: comments.map((c) => ({
        comment_id: c.comment_id,
        author: author(c),
        mine: !!c.author_id && viewer.includes(c.author_id),
        outside: c.via === "word" || c.via === "review_link",
        via: c.via,
        at: c.created_at,
        when: monthDayTime(c.created_at),
        body: c.body,
        edited: c.history.length > 0,
        withdrawable: !!c.author_id && viewer.includes(c.author_id) && c === last,
      })),
    };
    out.set(root.requirement_id, [...(out.get(root.requirement_id) ?? []), view]);
  }
  for (const [id, list] of out) out.set(id, orderThreads(list));
  return out;
}

/** Open threads in the order their words come (the whole answer's last), then the resolved, oldest first. */
export function orderThreads(list: readonly ThreadView[]): ThreadView[] {
  const key = (t: ThreadView) => (t.at === null ? Number.MAX_SAFE_INTEGER : t.at);
  const open = list.filter((t) => !t.resolved).sort((a, b) => key(a) - key(b) || a.comments[0].at.localeCompare(b.comments[0].at));
  const done = list.filter((t) => t.resolved).sort((a, b) => a.comments[0].at.localeCompare(b.comments[0].at));
  return [...open, ...done];
}

/** Open threads per question, for a count line or a filter. */
export function openCounts(db: Db, rfp_id: string): Map<string, number> {
  const rows = db
    .select({ id: answer_comments.requirement_id, n: sql<number>`count(*)` })
    .from(answer_comments)
    .where(and(eq(answer_comments.rfp_id, rfp_id), sql`${answer_comments.comment_id} = ${answer_comments.thread_id}`, eq(answer_comments.state, "open"), isNull(answer_comments.withdrawn_at)))
    .groupBy(answer_comments.requirement_id)
    .all();
  return new Map(rows.map((r) => [r.id, r.n] as const));
}

/** An open thread that asks something of a person and waits on them: its latest word isn't theirs. */
export interface ForYou {
  thread_id: string;
  rfp_id: string;
  requirement_id: string;
  /** Who asked, as People has them, or the name typed in Word. */
  asked_by: string;
  body: string;
  created_at: string;
}

/**
 * D-204: the open threads for a person (`ids`: their People row and sign-in id) whose last comment
 * isn't theirs. A reply from them, or a resolve, takes the thread off their Today and out of Needs me.
 */
export function threadsForYou(db: Db, ids: readonly string[], opts: { rfp_ids?: readonly string[] } = {}): ForYou[] {
  if (!ids.length || (opts.rfp_ids && !opts.rfp_ids.length)) return [];
  const roots = db
    .select()
    .from(answer_comments)
    .where(
      and(
        inArray(answer_comments.for_person_id, [...ids]),
        sql`${answer_comments.comment_id} = ${answer_comments.thread_id}`,
        eq(answer_comments.state, "open"),
        isNull(answer_comments.withdrawn_at),
        ...(opts.rfp_ids ? [inArray(answer_comments.rfp_id, [...opts.rfp_ids])] : []),
      ),
    )
    .orderBy(asc(answer_comments.created_at))
    .all();
  if (!roots.length) return [];
  const last = new Map<string, Row>();
  for (const r of db
    .select()
    .from(answer_comments)
    .where(and(inArray(answer_comments.thread_id, roots.map((r) => r.thread_id)), isNull(answer_comments.withdrawn_at)))
    .orderBy(asc(answer_comments.ordinal))
    .all())
    last.set(r.thread_id, r);
  const roster = peopleNames(db);
  return roots
    .filter((r) => {
      const l = last.get(r.thread_id) ?? r;
      // A reply typed in Word carries only the name: theirs when it is the name People has for them.
      const theirs = l.author_id ? ids.includes(l.author_id) : l.via === "word" && l.author_name.trim() === roster.get(r.for_person_id ?? "");
      return !theirs;
    })
    .map((r) => ({
      thread_id: r.thread_id,
      rfp_id: r.rfp_id,
      requirement_id: r.requirement_id,
      asked_by: (r.via === "app" || r.via === "ask") && r.author_id ? actorName(r.author_id, roster) : r.author_name,
      body: r.body,
      created_at: r.created_at,
    }));
}

/** Who "For" offers on a comment: everyone on People, signed in or not, by name, but the writer (`me`: their ids). */
export function commentPeople(db: Db, me: readonly string[] = []): Array<{ id: string; name: string }> {
  return db
    .select({ id: people.person_id, name: people.name })
    .from(people)
    .orderBy(asc(people.name))
    .all()
    .filter((p) => !me.includes(p.id));
}
