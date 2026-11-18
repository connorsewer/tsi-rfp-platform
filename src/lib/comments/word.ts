import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { answer_comments, requirements, response_items } from "@/lib/domain/schema";
import type { Tx } from "@/lib/domain/tx";
import { actorName } from "@/lib/shell/people";
import { peopleNames } from "@/lib/people/roster";
import { findQuote } from "./anchor";
import { COMMENT_MAX, QUOTE_MAX } from "./limits";

/**
 * D-204, PR B: comments out to Word and back. Every open thread goes out in a working copy as
 * real Word comments under their authors, and what comes back in the file (replies, new
 * comments, edits, threads resolved in Word) lands on the same threads. The round-trip key is
 * the comment's paragraph id, derived from its comment_id, which Word keeps through editing;
 * when Word has rewritten it, the author and the minute the comment was written still match.
 */

type Row = typeof answer_comments.$inferSelect;

/** The comment's paragraph id in the Word file: eight hex digits under 0x80000000, as Word requires, never zero. */
export function wordKey(comment_id: string): string {
  const n = createHash("sha256").update(comment_id).digest().readUInt32BE(0) & 0x7fffffff;
  return (n || 1).toString(16).toUpperCase().padStart(8, "0");
}

/** "Nikki Parker" → "NP": Word's balloon shows them. */
export const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

export interface WordThreadOut {
  thread_id: string;
  /** The words it is on; empty for the whole answer. */
  quote: string;
  comments: Array<{ comment_id: string; key: string; author: string; at: Date; body: string }>;
}

/**
 * The open threads a working copy carries, by question: resolved threads stay home (Connor,
 * 14 Oct), withdrawn comments never travel, and a person at the app goes out under their name on People.
 */
export function threadsForWord(db: Db, rfp_id: string, requirement_ids: readonly string[]): Map<string, WordThreadOut[]> {
  const out = new Map<string, WordThreadOut[]>();
  if (!requirement_ids.length) return out;
  const rows = db
    .select()
    .from(answer_comments)
    .where(and(eq(answer_comments.rfp_id, rfp_id), inArray(answer_comments.requirement_id, [...requirement_ids]), isNull(answer_comments.withdrawn_at)))
    .orderBy(asc(answer_comments.created_at), asc(answer_comments.ordinal))
    .all();
  const roster = peopleNames(db);
  const name = (r: Row) => ((r.via === "app" || r.via === "ask") && r.author_id ? actorName(r.author_id, roster) : r.author_name);
  const roots = rows.filter((r) => r.comment_id === r.thread_id && r.state === "open");
  for (const root of roots) {
    const list = rows.filter((r) => r.thread_id === root.thread_id).sort((a, b) => a.ordinal - b.ordinal);
    const thread: WordThreadOut = {
      thread_id: root.thread_id,
      quote: root.anchor_quote,
      comments: list.map((c) => ({ comment_id: c.comment_id, key: wordKey(c.comment_id), author: name(c), at: new Date(c.created_at), body: c.body })),
    };
    out.set(root.requirement_id, [...(out.get(root.requirement_id) ?? []), thread]);
  }
  return out;
}

/** One comment as the file holds it (`word-extras.ts` reads it). */
export interface CommentInFile {
  /** D-414: on the cover or the letter of a branded copy. It lands on no answer; Changes from Word shows it. */
  letter?: boolean;
  /** Its paragraph id, when Word kept one. */
  key: string | null;
  /** The paragraph id of the comment it replies to. */
  parent: string | null;
  /** Resolved in Word ("Mark as done"). */
  done: boolean;
  author: string;
  /** When it was written, as Word recorded it. */
  date: string | null;
  text: string;
  /** The question whose box it is on, or the one after it when it sits outside every box. */
  on: string | null;
  /** The words its range covers inside the box; null outside a box. */
  words: string | null;
}

export interface FromWordCounts {
  replies: number;
  added: number;
  edited: number;
  resolved: number;
  /** Resolved in Word, but someone replied in the app after the file went out, so it stays open. */
  kept_open: number;
}

const minute = (iso: string | null | undefined) => (iso ? iso.slice(0, 16) : "");
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

/** Word's date when it reads as a time not after the upload, else the upload's. */
function whenWritten(date: string | null, now: Date): string {
  const t = date ? Date.parse(date) : NaN;
  return Number.isFinite(t) && t <= now.getTime() ? new Date(t).toISOString() : now.toISOString();
}

/**
 * What a working copy brought back, landed on the threads, per the rules in D-204: a comment that
 * went out unchanged is nothing; its words edited in Word are an edit; a reply is a reply (and opens
 * a resolved thread); a thread resolved in Word is resolved, recorded under the uploader; a comment
 * the app didn't send is a new thread in the outside-words mark. A comment deleted in Word changes
 * nothing, and the same file twice adds nothing. Runs inside the upload's transaction.
 */
export function commentsFromWord(
  tx: Tx,
  input: { rfp_id: string; document_import_id: string; uploader: string; comments: readonly CommentInFile[]; now: Date },
): FromWordCounts {
  const counts: FromWordCounts = { replies: 0, added: 0, edited: 0, resolved: 0, kept_open: 0 };
  if (!input.comments.length) return counts;
  const db = tx as unknown as Db;
  const rows = db.select().from(answer_comments).where(eq(answer_comments.rfp_id, input.rfp_id)).all();
  const byKey = new Map<string, Row>();
  for (const r of rows) {
    byKey.set(wordKey(r.comment_id), r);
    if (r.word_key) byKey.set(r.word_key, r);
  }
  const questions = new Set(db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.rfp_id, input.rfp_id)).all().map((r) => r.id));
  const uploaderName = actorName(input.uploader, peopleNames(db));
  const event = (event_type: Parameters<typeof recordEvent>[1]["event_type"], row: Pick<Row, "comment_id" | "requirement_id" | "thread_id">, extra: Record<string, unknown> = {}, states: { previous_state?: string; new_state?: string } = {}) =>
    recordEvent(tx, {
      correlation_id: `import-${input.document_import_id}`,
      rfp_id: input.rfp_id,
      event_type,
      actor_type: "user",
      actor_id: input.uploader,
      related_object_type: "answer_comment",
      related_object_id: row.comment_id,
      ...states,
      metadata: { requirement_id: row.requirement_id, thread_id: row.thread_id, source: "word", document_import_id: input.document_import_id, ...extra },
    });

  /** A comment the app sent out: by its key, or by who wrote it and the minute they did. */
  const ours = (c: CommentInFile): Row | undefined =>
    (c.key ? byKey.get(c.key) : undefined) ?? rows.find((r) => !r.withdrawn_at && r.author_name === c.author && minute(r.created_at) === minute(c.date) && minute(c.date) !== "");
  /** The key a comment born in Word is remembered by, so the same file twice adds nothing. */
  const keyOf = (c: CommentInFile) => c.key ?? `${c.author}|${c.date ?? ""}|${createHash("sha256").update(c.text).digest("hex").slice(0, 12)}`;

  const insert = (values: typeof answer_comments.$inferInsert): Row => {
    const row = db.insert(answer_comments).values(values).returning().get();
    rows.push(row);
    byKey.set(values.word_key!, row);
    return row;
  };
  /** A reply on `root`'s thread under the name typed in Word; a reply on a resolved thread opens it. False when it came before. */
  const reply = (root: Row, c: CommentInFile, text: string, word_key: string): boolean => {
    if (root.withdrawn_at || byKey.has(word_key)) return false;
    const next = (db.select({ n: sql<number>`max(${answer_comments.ordinal})` }).from(answer_comments).where(eq(answer_comments.thread_id, root.thread_id)).get()?.n ?? 0) + 1;
    const reopens = root.state === "resolved";
    const row = insert({
      comment_id: crypto.randomUUID(),
      rfp_id: input.rfp_id,
      requirement_id: root.requirement_id,
      thread_id: root.thread_id,
      ordinal: next,
      body: text,
      author_id: null,
      author_name: c.author,
      via: "word",
      created_at: whenWritten(c.date, input.now),
      document_import_id: input.document_import_id,
      word_key,
    });
    if (reopens) {
      db.update(answer_comments).set({ state: "open", resolved_by: null, resolved_at: null, resolved_note: null }).where(eq(answer_comments.comment_id, root.comment_id)).run();
      root.state = "open";
    }
    event("comment.replied", row, { word_author: c.author, ...(reopens ? { reopened: true } : {}) });
    return true;
  };
  /**
   * Its words changed in Word. Only a comment's author changes its words (comments.ts): the uploader's
   * own comment, or one born in Word under the same typed name, takes the edit, the earlier words in
   * its history. Anyone else's comment keeps its words, and the new words land as a reply on its
   * thread under the name typed in Word, so nobody's comment ever says what they didn't write.
   */
  const changed = (mine: Row, c: CommentInFile, text: string): "edited" | "replied" | null => {
    if (mine.withdrawn_at || same(mine.body, text)) return null;
    const theirs = (mine.author_id !== null && mine.author_id === input.uploader) || (mine.author_id === null && mine.via === "word" && mine.author_name === c.author);
    if (!theirs) {
      const root = rows.find((r) => r.comment_id === mine.thread_id);
      const key = `edit:${mine.comment_id}:${createHash("sha256").update(text).digest("hex").slice(0, 12)}`;
      return root && reply(root, c, text, key) ? "replied" : null;
    }
    db.update(answer_comments)
      .set({ body: text, history: [...mine.history, { body: mine.body, by: input.uploader, at: input.now.toISOString() }] })
      .where(eq(answer_comments.comment_id, mine.comment_id))
      .run();
    event("comment.edited", mine, { word_author: c.author }, { previous_state: mine.body, new_state: text });
    mine.body = text;
    return "edited";
  };
  const tally = (how: "edited" | "replied" | null) => {
    if (how === "edited") counts.edited++;
    else if (how === "replied") counts.replies++;
  };
  /** A comment the app didn't send, as a new thread on the words its range covers; false when it has nowhere to go or came before. */
  const newThread = (c: CommentInFile, text: string): boolean => {
    if (!c.on || !questions.has(c.on)) return false;
    if (byKey.has(keyOf(c))) return false;
    const latest = db.select({ version: response_items.version, text: response_items.response_text }).from(response_items).where(eq(response_items.requirement_id, c.on)).orderBy(sql`${response_items.version} desc`).get();
    const quote = clip((c.words ?? "").replace(/\s+/g, " ").trim(), QUOTE_MAX);
    const found = quote && latest ? findQuote(latest.text, quote) : null;
    const comment_id = crypto.randomUUID();
    const row = insert({
      comment_id,
      rfp_id: input.rfp_id,
      requirement_id: c.on,
      thread_id: comment_id,
      ordinal: 0,
      anchor_version: quote ? (latest?.version ?? null) : null,
      anchor_quote: quote,
      anchor_start: found ? found.start : null,
      body: text,
      author_id: null,
      author_name: c.author,
      via: "word",
      created_at: whenWritten(c.date, input.now),
      document_import_id: input.document_import_id,
      word_key: keyOf(c),
    });
    event("comment.added", row, { word_author: c.author, on_words: quote !== "", from_file: true });
    return true;
  };

  // Roots first, so a reply in the same file finds the thread a new comment started.
  // D-414: a comment on a branded copy's cover or letter lands on no answer; Changes from Word shows it.
  const roots = input.comments.filter((c) => !c.parent && !c.letter);
  const replies = input.comments.filter((c) => c.parent && !c.letter);
  for (const c of roots) {
    const text = clip(c.text.trim(), COMMENT_MAX);
    if (!text) continue;
    const mine = ours(c);
    if (mine) {
      tally(changed(mine, c, text));
      continue;
    }
    if (newThread(c, text)) counts.added++;
  }

  for (const c of replies) {
    const text = clip(c.text.trim(), COMMENT_MAX);
    if (!text) continue;
    const mine = ours(c);
    if (mine) {
      tally(changed(mine, c, text));
      continue;
    }
    if (byKey.has(keyOf(c))) continue;
    const parent = byKey.get(c.parent!);
    const root = parent && rows.find((r) => r.comment_id === parent.thread_id);
    // A reply to something the app doesn't hold (its own note, say) still carries a person's words: a new thread.
    if (!root) {
      if (newThread(c, text)) counts.added++;
      continue;
    }
    if (reply(root, c, text, keyOf(c))) counts.replies++;
  }

  // Resolved in Word: recorded under the uploader, naming the file. A reply written in the app after
  // the file's newest word on the thread keeps it open: someone answered since the copy went out.
  for (const c of roots.filter((x) => x.done)) {
    const root = ours(c) ?? (c.key || c.date ? byKey.get(keyOf(c)) : undefined);
    if (!root || root.withdrawn_at || root.state !== "open" || root.comment_id !== root.thread_id) continue;
    const thread = rows.filter((r) => r.thread_id === root.thread_id && !r.withdrawn_at);
    const inFile = input.comments.filter((x) => x === c || (x.parent && byKey.get(x.parent)?.thread_id === root.thread_id));
    const fileLatest = Math.max(...inFile.map((x) => (x.date ? Date.parse(x.date) : 0)).filter(Number.isFinite), 0);
    const answeredSince = thread.some((r) => r.via !== "word" && fileLatest > 0 && Date.parse(r.created_at) > fileLatest + 60_000);
    if (answeredSince) {
      counts.kept_open++;
      continue;
    }
    const note = `Resolved in Word, recorded by ${uploaderName}`;
    db.update(answer_comments).set({ state: "resolved", resolved_by: input.uploader, resolved_at: input.now.toISOString(), resolved_note: note }).where(eq(answer_comments.comment_id, root.comment_id)).run();
    root.state = "resolved";
    event("comment.resolved", root, { in_word: true }, { previous_state: "open", new_state: "resolved" });
    counts.resolved++;
  }
  return counts;
}

/** "3 comments came back: 1 reply, 1 new, 1 resolved in Word"; null when none did. */
export function fromWordLine(c: Partial<FromWordCounts> | null | undefined): string | null {
  if (!c) return null;
  const parts = [
    c.replies ? `${c.replies} ${c.replies === 1 ? "reply" : "replies"}` : null,
    c.added ? `${c.added} new` : null,
    c.edited ? `${c.edited} edited` : null,
    c.resolved ? `${c.resolved} resolved in Word` : null,
    c.kept_open ? `${c.kept_open} resolved in Word but answered here since, so still open` : null,
  ].filter(Boolean);
  const n = (c.replies ?? 0) + (c.added ?? 0) + (c.edited ?? 0) + (c.resolved ?? 0) + (c.kept_open ?? 0);
  return n ? `${n} ${n === 1 ? "comment" : "comments"} came back: ${parts.join(", ")}` : null;
}
