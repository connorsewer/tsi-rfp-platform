import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "./db";
import { momentWords } from "@/lib/format/date";
import { FORMER_COLLEAGUE, FORMER_PREFIX } from "@/lib/shell/people";
import { APPROVED_STATUSES, isApprovedStatus } from "@/lib/review/approved";
import { keptAtRevision } from "./revisions";
import { accounts, agent_keys, people, response_items, workflow_events } from "./schema";

export type ResponseItem = typeof response_items.$inferSelect;

/**
 * Speed: only each requirement's latest version is read, through the (requirement_id, version) index, so an
 * answer saved many times does not load every older version's words to throw them away.
 */
export const IS_LATEST = sql`${response_items.version} = (select max(v.version) from response_items v where v.requirement_id = ${response_items.requirement_id})`;

/**
 * D-613. An approved answer, for anything that credits or counts approvals: only the current version's
 * approval counts. An approved v1 under a newer v2 is not approved words; the v2 is what the question says now.
 */
export const APPROVED_CURRENT = and(IS_LATEST, inArray(response_items.status, [...APPROVED_STATUSES]))!;

/** D-655: one page needs every answer's words several times, so they are read once per revision. */
const newestAnswers = (db: Db, rfp_id: string): readonly ResponseItem[] =>
  keptAtRevision(db, "newest_answers", rfp_id, "", () => db.select().from(response_items).where(and(eq(response_items.rfp_id, rfp_id), IS_LATEST)).all());

/**
 * The latest `response_items` version per requirement for one RFP, keyed by requirement_id. Its rows are shared: never change one.
 * With `approvedOnly`, a requirement is kept only when that latest version is approved: an
 * approved v2 under an unapproved v3 is an open question, and nothing ships for it.
 */
export function latestResponses(db: Db, rfp_id: string, opts: { approvedOnly?: boolean } = {}): Map<string, ResponseItem> {
  const latest = new Map<string, ResponseItem>();
  for (const row of newestAnswers(db, rfp_id)) latest.set(row.requirement_id, row);
  if (opts.approvedOnly) for (const [id, row] of latest) if (!isApprovedStatus(row.status)) latest.delete(id);
  return latest;
}

export interface LatestStatus {
  version: number;
  status: ResponseItem["status"];
  created_at: string;
  owner_approved_at: string | null;
  final_approved_at: string | null;
}

/**
 * `latestResponses` without the words: the latest version's number, status and approval times per
 * requirement. For counts that read every question on every page load (D-480), so a long RFP's text is
 * not loaded to be thrown away.
 */
export function latestStatuses(db: Db, rfp_id: string): Map<string, LatestStatus> {
  const latest = new Map<string, LatestStatus>();
  for (const { requirement_id, ...row } of db
    .select({
      requirement_id: response_items.requirement_id,
      version: response_items.version,
      status: response_items.status,
      created_at: response_items.created_at,
      owner_approved_at: response_items.owner_approved_at,
      final_approved_at: response_items.final_approved_at,
    })
    .from(response_items)
    .where(and(eq(response_items.rfp_id, rfp_id), IS_LATEST))
    .all())
    latest.set(requirement_id, row);
  return latest;
}

/** The highest version of one requirement's answer. */
export function currentResponse(db: Db, requirement_id: string): ResponseItem | undefined {
  return db.select().from(response_items).where(eq(response_items.requirement_id, requirement_id)).orderBy(desc(response_items.version)).get();
}

/**
 * D-613. The number the question's next version takes: one past `read`, the latest version the writer read, and one
 * past every version Undo or a take back withdrew (`response_item.draft_withdrawn` keeps its number). A number names
 * one set of words forever, so a comment, a ready section or an event that names v3 never points at other words.
 * It counts from what the writer read, not from the table now, so two saves from the same version still meet the
 * unique index and `writeVersion` tells the second who saved first.
 */
export function nextVersionNumber(db: Db, w: { rfp_id: string; requirement_id: string }, read: number | undefined): number {
  const withdrawn =
    db
      .select({ v: sql<number | null>`max(cast(json_extract(${workflow_events.metadata}, '$.version') as integer))` })
      .from(workflow_events)
      .where(
        and(
          eq(workflow_events.rfp_id, w.rfp_id),
          eq(workflow_events.event_type, "response_item.draft_withdrawn"),
          sql`json_extract(${workflow_events.metadata}, '$.requirement_id') = ${w.requirement_id}`,
        ),
      )
      .get()?.v ?? 0;
  return Math.max(read ?? 0, withdrawn) + 1;
}

/**
 * The number a write that only starts an answer takes. When someone wrote a version meanwhile it is that version's
 * own number, so the insert meets the unique index and `writeVersion` says who saved first; else `nextVersionNumber`.
 */
export function firstVersion(db: Db, w: { rfp_id: string; requirement_id: string }): number {
  return currentResponse(db, w.requirement_id)?.version ?? nextVersionNumber(db, w, undefined);
}

/**
 * D-430. Who saved the newer version, and when: what a person sees when their save is refused because
 * someone saved first. Always a name a person reads, never an account or key id: a person by their
 * People name, the drafter as "Signet", an agent key as "Agent <key> for <person>", an erased person
 * as "Former colleague".
 */
export interface SavedFirst {
  version: number;
  response_item_id: string;
  by: string;
  /** The drafter wrote it, so the page says "drafted" rather than "saved". */
  drafted: boolean;
  /** ISO instant the newer version was saved. */
  at: string;
}

/** A person's name from their account's actor id or their People id, else a `first.last` id read as a name, else null. */
function personName(db: Db, actor_id: string): string | null {
  if (actor_id.startsWith(FORMER_PREFIX)) return FORMER_COLLEAGUE;
  if (actor_id === "system") return null;
  const named = db.select({ name: people.name }).from(accounts).innerJoin(people, eq(people.person_id, accounts.person_id)).where(eq(accounts.actor_id, actor_id)).get()?.name;
  if (named) return named;
  // An expert's edit from a review link is filed under their People id (they have no account).
  const expert = db.select({ name: people.name }).from(people).where(eq(people.person_id, actor_id)).get()?.name;
  if (expert) return expert;
  // `first.last` (or a lone lowercase name) reads as a name; `module.function` is Signet's own and has a capital in it.
  if (/^[a-z]+(\.[a-z]+)?$/.test(actor_id)) return actor_id.split(".").map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ");
  return null;
}

/** The name a saved version goes by, for the refusal and the notice. */
export function savedByName(db: Db, row: Pick<ResponseItem, "edited_by" | "ai_run_id">): string {
  const id = row.edited_by;
  if (!id) return "Signet";
  if (id.startsWith("agent.")) {
    const name = id.slice("agent.".length);
    const owner = db.select({ on_behalf_of: agent_keys.on_behalf_of }).from(agent_keys).where(eq(agent_keys.name, name)).get()?.on_behalf_of;
    const person = owner ? personName(db, owner) : null;
    return person ? `Agent ${name} for ${person}` : `Agent ${name}`;
  }
  // A system actor (`module.function`) is Signet's own work: a draft, a reword, a copy from last time.
  return personName(db, id) ?? "Signet";
}

export function savedFirst(db: Db, latest: ResponseItem): SavedFirst {
  const by = savedByName(db, latest);
  // Signet's own versions (a draft, a reword, a copy from last time) read as drafted.
  return { version: latest.version, response_item_id: latest.response_item_id, by, drafted: by === "Signet", at: latest.edited_at ?? latest.created_at };
}

/**
 * The plain refusal when someone else saved first. The stale-version guard says it before a
 * write; a write that loses the race on `response_items_req_version_idx` says it after.
 * `open` is the version the person had open, when they had one.
 */
export function savedMeanwhile(db: Db, latest: ResponseItem, open?: number): { message: string; saved_first: SavedFirst } {
  const first = savedFirst(db, latest);
  const verb = first.drafted ? "drafted" : "saved";
  const after = open === undefined || open < 1 ? "" : `, after version ${open} was opened`;
  return {
    message: `${first.by} ${verb} version ${first.version} on ${momentWords(first.at)}${after}. Read version ${first.version} first, then try again.`,
    saved_first: first,
  };
}

/** True when a write hit a unique index. Drizzle may wrap the driver's error, so the causes are read too. */
export function isDuplicateVersion(error: unknown): boolean {
  for (let e = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    if ((e as { code?: unknown }).code === "SQLITE_CONSTRAINT_UNIQUE") return true;
  }
  return false;
}

export type VersionWrite<T> = { ok: true; value: T } | { ok: false; error: string; saved_first?: SavedFirst };

/**
 * Runs one versioned write of a requirement's answer in a transaction. When the insert loses
 * the race for its version number, nothing the write did stays, and the caller gets the
 * refusal instead of an exception. Any other error still throws.
 */
export function writeVersion<T>(db: Db, input: { requirement_id: string; open?: number }, write: () => T): VersionWrite<T> {
  try {
    return { ok: true, value: db.transaction(() => write()) };
  } catch (error) {
    if (!isDuplicateVersion(error)) throw error;
    const latest = currentResponse(db, input.requirement_id);
    if (!latest) return { ok: false, error: "Someone else saved this answer at the same moment. Read it again first, then try again." };
    const said = savedMeanwhile(db, latest, input.open);
    return { ok: false, error: said.message, saved_first: said.saved_first };
  }
}
