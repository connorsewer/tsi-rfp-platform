import { createHash } from "node:crypto";
import { isAgentActor } from "@/lib/domain/actor-kind";
import path from "node:path";
import { and, asc, count, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { Db } from "@/lib/domain/db";
import type { FEEDBACK_KIND, FEEDBACK_STATUS, Via } from "@/lib/domain/enums";
import { accounts, feedback_notes, feedback_replies, rfp_opportunities } from "@/lib/domain/schema";
import { scrub } from "@/lib/ask/store";
import { displayBytes, makeDisplayCopy } from "@/lib/media/display";
import { rfpShortName } from "@/lib/rfp/short-name";
import { runningVersion } from "@/lib/settings/version";
import { signInOn } from "@/lib/shell/actor";
import { actorName } from "@/lib/shell/people";
import { DAY_MS } from "@/lib/time/day";
import { PICTURE_MAX_BYTES } from "./limits";

/**
 * D-239. Feedback: a person tells the team something in Signet is broken or could be better, from
 * the page they are on, without going through anyone. The note keeps their words and where they
 * were; a super admin (or their agent key, which a Claude triage loop uses) answers on the note and
 * sets where it stands. The sender sees the answers on My feedback, and a new one on Today.
 *
 * The words are a person's, kept as they wrote them (secrets scrubbed), and go out to an agent fenced
 * as untrusted record text. The path holds ids, never record words. A screenshot is kept as its
 * WebP copy only (no camera metadata), at `data/feedback/<sha256>.webp`.
 */

export type FeedbackKind = (typeof FEEDBACK_KIND)[number];
export type FeedbackStatus = (typeof FEEDBACK_STATUS)[number];

export const FEEDBACK_MAX = 4000;
export const REPLY_MAX = 4000;
/** Notes one person sends in a day. A real day is a handful; this stops a stuck key or a loop. */
export const FEEDBACK_PER_DAY = 30;
/** A screenshot as it arrives, before its copy is made. */
export { PICTURE_MAX_BYTES };
export const FEEDBACK_PICTURE_DIR = path.join("data", "feedback");

/** Where a note stands, as the sender reads it. */
export const STATUS_WORDS: Record<FeedbackStatus, string> = {
  received: "Received",
  working: "Being worked on",
  question: "Question for you",
  fixed: "Fixed",
  wont_do: "Not planned",
};
export const KIND_WORDS: Record<FeedbackKind, string> = { bug: "Something's broken", idea: "An idea" };

/** Still on someone's list: not fixed and not turned down. */
export const OPEN_STATUSES: readonly FeedbackStatus[] = ["received", "working", "question"];

export interface FeedbackInput {
  kind: FeedbackKind;
  body: string;
  /** The page's path and query, as the browser had it. */
  path?: string | null;
  page_title?: string | null;
  viewport?: string | null;
  picture?: { bytes: Buffer; mime: string } | null;
}

export interface FeedbackReplyView {
  reply_id: string;
  author: string;
  /** Written by the note's sender (their own follow-up), else by whoever answers. */
  mine: boolean;
  body: string;
  written_at: string;
}

export interface FeedbackView {
  note_id: string;
  sender: string;
  sender_id: string;
  kind: FeedbackKind;
  body: string;
  path: string | null;
  page_title: string | null;
  viewport: string | null;
  build: string | null;
  via: string;
  rfp: { rfp_id: string; rfp_name: string } | null;
  has_picture: boolean;
  status: FeedbackStatus;
  status_at: string | null;
  sent_at: string;
  seen_at: string | null;
  replies: FeedbackReplyView[];
}

const oneLine = (s: string | null | undefined, max: number) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};

/** Words as they're kept: secrets scrubbed, line breaks kept, the ends trimmed. */
const wordsOf = (s: string) => scrub(s).replace(/\r\n?/g, "\n").trim();

/** A path inside the app: starts with one slash, no scheme or host, at most 500 characters. Anything else isn't kept. */
export function cleanPath(p: string | null | undefined): string | null {
  const t = (p ?? "").trim();
  if (!t.startsWith("/") || t.startsWith("//") || /\s/.test(t)) return null;
  return t.slice(0, 500);
}

const VIEWPORT = /^\d{2,5}×\d{2,5}$/;

/** The RFP a path is under, when it names one that exists. */
function rfpOfPath(db: Db, p: string | null): string | null {
  const id = p?.match(/^\/rfps\/([^/?#]+)/)?.[1];
  if (!id) return null;
  const row = db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, decodeURIComponent(id))).get();
  return row?.id ?? null;
}

/** Saves the screenshot's copy and returns its hash; null when it isn't a picture Signet can copy. */
async function keepPicture(picture: { bytes: Buffer; mime: string }, dir: string): Promise<string | null> {
  if (picture.bytes.length === 0 || picture.bytes.length > PICTURE_MAX_BYTES) return null;
  const sha = createHash("sha256").update(picture.bytes).digest("hex");
  return (await makeDisplayCopy(picture.bytes, sha, picture.mime, dir)) ? sha : null;
}

/** Checks the words and the day's count; the refusal, or null to go on. */
export function feedbackRefused(db: Db, actor_id: string, body: string, now = new Date()): ActionRefusal | null {
  const words = wordsOf(body);
  if (!words) return refusal("feedback_empty");
  if (words.length > FEEDBACK_MAX) return refusal("feedback_long", { max: FEEDBACK_MAX });
  const since = new Date(now.getTime() - DAY_MS).toISOString();
  const today = db.select({ n: count() }).from(feedback_notes).where(and(eq(feedback_notes.actor_id, actor_id), gte(feedback_notes.sent_at, since))).get()?.n ?? 0;
  if (today >= FEEDBACK_PER_DAY) return refusal("feedback_today", { max: FEEDBACK_PER_DAY });
  return null;
}

/** Sends a person's feedback: their words and where they were. */
export async function sendFeedback(
  db: Db,
  p: { actor_id: string },
  input: FeedbackInput,
  via: Via,
  opts: { now?: Date; pictureDir?: string } = {},
): Promise<{ ok: true; note_id: string } | ActionRefusal> {
  const now = opts.now ?? new Date();
  const refused = feedbackRefused(db, p.actor_id, input.body, now);
  if (refused) return refused;
  let picture_sha256: string | null = null;
  if (input.picture) {
    picture_sha256 = await keepPicture(input.picture, opts.pictureDir ?? FEEDBACK_PICTURE_DIR);
    if (!picture_sha256) return refusal("feedback_picture");
  }
  const where = cleanPath(input.path);
  const viewport = oneLine(input.viewport, 20);
  const row = db
    .insert(feedback_notes)
    .values({
      actor_id: p.actor_id,
      kind: input.kind,
      body: wordsOf(input.body),
      path: where,
      rfp_id: rfpOfPath(db, where),
      page_title: oneLine(scrub(input.page_title ?? ""), 200),
      viewport: viewport && VIEWPORT.test(viewport) ? viewport : null,
      build: runningVersion()?.commit ?? null,
      picture_sha256,
      via,
      sent_at: now.toISOString(),
    })
    .returning({ note_id: feedback_notes.note_id })
    .get();
  return { ok: true, note_id: row.note_id };
}

/** Whether this person answers feedback: a super admin who can sign in, or the demo actor while sign-in is off. */
export function answersFeedback(db: Db, actor_id: string): boolean {
  const a = db.select({ role: accounts.role, off: accounts.turned_off_at }).from(accounts).where(eq(accounts.actor_id, actor_id)).get();
  if (!a) return !signInOn();
  return !a.off && a.role === "super_admin";
}

function viewsOf(db: Db, rows: (typeof feedback_notes.$inferSelect)[]): FeedbackView[] {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.note_id);
  const replies = db.select().from(feedback_replies).where(inArray(feedback_replies.note_id, ids)).orderBy(asc(feedback_replies.written_at)).all();
  const rfpIds = [...new Set(rows.map((r) => r.rfp_id).filter((x): x is string => !!x))];
  const rfps = new Map(
    rfpIds.length
      ? db
          .select({ rfp_id: rfp_opportunities.rfp_id, rfp_name: rfp_opportunities.rfp_name, issuer_name: rfp_opportunities.issuer_name, solicitation_number: rfp_opportunities.solicitation_number })
          .from(rfp_opportunities)
          .where(inArray(rfp_opportunities.rfp_id, rfpIds))
          .all()
          // The short name the rest of the app shows ("SGI RFP 26-26").
          .map((r) => [r.rfp_id, { rfp_id: r.rfp_id, rfp_name: rfpShortName(r) }] as const)
      : [],
  );
  return rows.map((r) => ({
    note_id: r.note_id,
    sender: actorName(r.actor_id),
    sender_id: r.actor_id,
    kind: r.kind,
    body: r.body,
    path: r.path,
    page_title: r.page_title,
    viewport: r.viewport,
    build: r.build,
    via: r.via,
    rfp: r.rfp_id ? (rfps.get(r.rfp_id) ?? null) : null,
    has_picture: !!r.picture_sha256,
    status: r.status,
    status_at: r.status_at,
    sent_at: r.sent_at,
    seen_at: r.seen_at,
    replies: replies
      .filter((x) => x.note_id === r.note_id)
      .map((x) => ({ reply_id: x.reply_id, author: authorName(x.author_id), mine: x.author_id === r.actor_id, body: x.body, written_at: x.written_at })),
  }));
}

/** An agent's answer reads as Signet's; a person's under their name. */
export const authorName = (author_id: string) => (isAgentActor(author_id) ? "Signet" : actorName(author_id));

/** The person's own notes, newest first. */
export function myFeedback(db: Db, actor_id: string): FeedbackView[] {
  return viewsOf(db, db.select().from(feedback_notes).where(eq(feedback_notes.actor_id, actor_id)).orderBy(desc(feedback_notes.sent_at)).all());
}

/** Everyone's notes for whoever answers them: open ones first, oldest first, then the rest newest first. */
export function allFeedback(db: Db, opts: { open?: boolean; since?: string; limit?: number } = {}): FeedbackView[] {
  const where = and(opts.open ? inArray(feedback_notes.status, [...OPEN_STATUSES]) : undefined, opts.since ? gte(feedback_notes.sent_at, opts.since) : undefined);
  const rows = db
    .select()
    .from(feedback_notes)
    .where(where)
    .orderBy(sql`case when ${feedback_notes.status} in ('received', 'working', 'question') then 0 else 1 end`, desc(feedback_notes.sent_at))
    .limit(opts.limit ?? 200)
    .all();
  return viewsOf(db, rows);
}

/** One note, for its sender or whoever answers; null for anyone else. */
export function feedbackNote(db: Db, actor_id: string, note_id: string, answerer = answersFeedback(db, actor_id)): FeedbackView | null {
  const row = db.select().from(feedback_notes).where(eq(feedback_notes.note_id, note_id)).get();
  if (!row || (row.actor_id !== actor_id && !answerer)) return null;
  return viewsOf(db, [row])[0];
}

/**
 * A reply on a note: the sender's own follow-up, or an answer from whoever answers feedback, who may
 * also say where it stands. The sender replying to a question puts it back to Received, so it is looked at again.
 */
export function replyToFeedback(
  db: Db,
  author: { actor_id: string; answers: boolean },
  note_id: string,
  input: { body?: string | null; status?: FeedbackStatus | null },
  now = new Date(),
): { ok: true; status: FeedbackStatus } | ActionRefusal {
  const row = db.select().from(feedback_notes).where(eq(feedback_notes.note_id, note_id)).get();
  const sender = !!row && row.actor_id === author.actor_id;
  if (!row || (!sender && !author.answers)) return refusal("feedback_missing");
  const words = wordsOf(input.body ?? "");
  if (words.length > REPLY_MAX) return refusal("feedback_long", { max: REPLY_MAX });
  const status = author.answers && input.status ? input.status : sender && row.status === "question" && words ? "received" : null;
  if (!words && !status) return refusal("feedback_empty");
  const at = now.toISOString();
  db.transaction((tx) => {
    if (words) tx.insert(feedback_replies).values({ note_id, author_id: author.actor_id, body: words, written_at: at }).run();
    if (status && status !== row.status) tx.update(feedback_notes).set({ status, status_by: author.actor_id, status_at: at }).where(eq(feedback_notes.note_id, note_id)).run();
    // The sender's own reply is one they've seen.
    if (sender) tx.update(feedback_notes).set({ seen_at: at }).where(eq(feedback_notes.note_id, note_id)).run();
  });
  return { ok: true, status: status ?? row.status };
}

/** The sender opened their notes: every answer so far is seen. */
export function markFeedbackSeen(db: Db, actor_id: string, now = new Date()): void {
  db.update(feedback_notes).set({ seen_at: now.toISOString() }).where(eq(feedback_notes.actor_id, actor_id)).run();
}

/** The sender's notes with an answer or a change of status since they last looked, for Today. */
export function unseenAnswers(db: Db, actor_ids: readonly string[]): Array<{ note_id: string; actor_id: string; body: string; status: FeedbackStatus; at: string }> {
  if (!actor_ids.length) return [];
  const notes = db.select().from(feedback_notes).where(inArray(feedback_notes.actor_id, [...actor_ids])).all();
  if (!notes.length) return [];
  const answers = db
    .select({ note_id: feedback_replies.note_id, at: sql<string>`max(${feedback_replies.written_at})` })
    .from(feedback_replies)
    .innerJoin(feedback_notes, eq(feedback_notes.note_id, feedback_replies.note_id))
    .where(and(inArray(feedback_replies.note_id, notes.map((n) => n.note_id)), sql`${feedback_replies.author_id} <> ${feedback_notes.actor_id}`))
    .groupBy(feedback_replies.note_id)
    .all();
  const lastAnswer = new Map(answers.map((a) => [a.note_id, a.at]));
  return notes
    .map((n) => {
      const changed = n.status_by && n.status_by !== n.actor_id ? n.status_at : null;
      const at = [lastAnswer.get(n.note_id), changed].filter((x): x is string => !!x).sort().pop() ?? null;
      return at && (!n.seen_at || at > n.seen_at) ? { note_id: n.note_id, actor_id: n.actor_id, body: n.body, status: n.status, at } : null;
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => b.at.localeCompare(a.at));
}

/** Notes still at Received, for whoever answers feedback. */
export function receivedCount(db: Db): number {
  return db.select({ n: count() }).from(feedback_notes).where(eq(feedback_notes.status, "received")).get()?.n ?? 0;
}

/** A note's screenshot copy, for its sender or whoever answers. */
export function feedbackPicture(db: Db, actor_id: string, note_id: string, dir = FEEDBACK_PICTURE_DIR): Buffer | null {
  const row = db.select({ sha: feedback_notes.picture_sha256, owner: feedback_notes.actor_id }).from(feedback_notes).where(eq(feedback_notes.note_id, note_id)).get();
  if (!row?.sha || (row.owner !== actor_id && !answersFeedback(db, actor_id))) return null;
  return displayBytes(row.sha, dir);
}
