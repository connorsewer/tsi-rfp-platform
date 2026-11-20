import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { expert_desks, expert_documents, expert_pages, review_requests, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { isSealed, openSecret, sealSecret, SecretUnavailable, secretsKeyState } from "@/lib/shell/secrets";
import { DESK_TARGETS, deskByToken, hashToken, pageByToken, reviewPath } from "./review-links";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-273. An expert's one link across every RFP. Whatever is routed to a person, on any RFP, lists on
 * it, grouped by RFP with the soonest due first, so an expert on four bids keeps one link instead of
 * four. It opens exactly what that person's RFP links (D-212) open, for every RFP at once: each item
 * is still its own review request, recorded as the named person. Each RFP's desk row stays as that
 * RFP's record, and desk links made before this keep working until the person's link is replaced or
 * stopped. Only the token's hash is used to find a link. With SECRETS_KEY set, the token is also kept
 * sealed (D-341) so a writer or super admin can copy it again from People, and each copy is recorded.
 * Nothing is sent from here (rule 8).
 */

export type PageRow = typeof expert_pages.$inferSelect;


/** Done items stay on the person's link this long after they're done, then drop off it. */
export const DONE_SHOWN_DAYS = 30;

/** The person's open link across RFPs, if any. */
export function openPageFor(db: Db, person_id: string): PageRow | null {
  return db.select().from(expert_pages).where(and(eq(expert_pages.person_id, person_id), eq(expert_pages.status, "open"))).get() ?? null;
}

/** Expiry is computed from the clock: nothing is written when a link lapses. */
export const pageLapsed = (page: Pick<PageRow, "expires_at">, now: Date = new Date()) => new Date(page.expires_at).getTime() <= now.getTime();

/** The person has a link across RFPs that still opens. */
export function hasOpenPage(db: Db, person_id: string, now: Date = new Date()): boolean {
  const page = openPageFor(db, person_id);
  return !!page && !pageLapsed(page, now);
}

function pageEvent(db: Db, page: PageRow, event_type: "expert_page.created" | "expert_page.replaced" | "expert_page.stopped" | "expert_page.link_copied", actor_id: string, metadata: Record<string, unknown>) {
  recordEvent(db, {
    correlation_id: page.page_id,
    rfp_id: null,
    event_type,
    actor_type: "user",
    actor_id,
    previous_state: event_type === "expert_page.created" || event_type === "expert_page.link_copied" ? null : "open",
    new_state: event_type === "expert_page.stopped" ? "revoked" : event_type === "expert_page.link_copied" ? null : "open",
    reason: null,
    related_object_type: "expert_page",
    related_object_id: page.page_id,
    // Never the token: the event log is readable by anyone who can see the record.
    metadata: { person_id: page.person_id, expires_at: page.expires_at, ...metadata },
  });
}

function revoke(db: Db, page: PageRow, actor_id: string, now: Date) {
  db.update(expert_pages).set({ status: "revoked", revoked_by: actor_id, revoked_at: now.toISOString(), token_sealed: null }).where(eq(expert_pages.page_id, page.page_id)).run();
}

/** Stops every RFP link the person still has open, so a replaced or stopped link leaves no older way in. */
function stopDesks(db: Db, person_id: string, actor_id: string, now: Date, keep?: string): number {
  return db
    .update(expert_desks)
    .set({ status: "revoked", revoked_by: actor_id, revoked_at: now.toISOString() })
    .where(and(eq(expert_desks.person_id, person_id), eq(expert_desks.status, "open"), keep ? ne(expert_desks.desk_id, keep) : undefined))
    .run().changes;
}

function newPage(db: Db, input: { person_id: string; created_by: string; now: Date; expires_at?: string; replaces?: PageRow | null }) {
  const token = randomBytes(32).toString("base64url");
  const fresh = new Date(input.now.getTime() + policy.sme.review_link_expiry_days.value * DAY_MS).toISOString();
  const expires_at = input.expires_at && input.expires_at > fresh ? input.expires_at : fresh;
  const page_id = randomUUID();
  // D-341: kept sealed for this row only while SECRETS_KEY is set; never stored in clear.
  const token_sealed = secretsKeyState() === "set" ? sealSecret(token, linkContext(page_id)) : null;
  const page = db
    .insert(expert_pages)
    .values({ page_id, token_hash: hashToken(token), token_sealed, person_id: input.person_id, created_by: input.created_by, created_at: input.now.toISOString(), expires_at })
    .returning()
    .get();
  pageEvent(db, page, input.replaces ? "expert_page.replaced" : "expert_page.created", input.created_by, input.replaces ? { replaced_page_id: input.replaces.page_id } : {});
  return { page, token };
}

export interface Routed {
  page: PageRow;
  /** The link, once, when this made or replaced it; null when the item went on a link the person already has. */
  token: string | null;
  path: string | null;
  /** An earlier link of theirs stopped working. */
  replaced: boolean;
}

/**
 * Puts what was just routed to a person on their link across RFPs. The link is made when they have
 * none, or theirs has lapsed (a lapsed link is never revived); asked to `replace`, as when an item
 * already out to them is sent again because they lost the link, a new one replaces it. Otherwise the
 * link's expiry moves out to `expires_at`, so it stays good while work arrives. Runs inside the
 * caller's transaction.
 */
export function routeToPage(db: Db, input: { person_id: string; requested_by: string; expires_at: string; replace?: boolean; keep_desk?: string; now?: Date }): Routed {
  const now = input.now ?? new Date();
  const existing = openPageFor(db, input.person_id);
  if (existing && !input.replace && !pageLapsed(existing, now)) {
    const expires_at = input.expires_at > existing.expires_at ? input.expires_at : existing.expires_at;
    const page = db.update(expert_pages).set({ expires_at }).where(eq(expert_pages.page_id, existing.page_id)).returning().get();
    return { page, token: null, path: null, replaced: false };
  }
  if (existing) revoke(db, existing, input.requested_by, now);
  // A re-send for a lost link stops every older RFP link that could still open their items, as New
  // link does; the record for the RFP being sent stays.
  if (input.replace) stopDesks(db, input.person_id, input.requested_by, now, input.keep_desk);
  const { page, token } = newPage(db, { person_id: input.person_id, created_by: input.requested_by, now, expires_at: input.expires_at, replaces: existing });
  return { page, token, path: reviewPath(token), replaced: !!existing };
}

export type PageActResult = { ok: true; page: PageRow; token: string; path: string; stopped_desks: number } | { ok: false; message: string };

/** Anything still waiting for the person, on any RFP. */
export function openItemCount(db: Db, person_id: string): number {
  return db
    .select({ id: review_requests.review_id })
    .from(review_requests)
    .where(and(eq(review_requests.reviewer_person_id, person_id), eq(review_requests.status, "open"), inArray(review_requests.target_type, DESK_TARGETS as never[])))
    .all().length;
}

/**
 * A new link for a person who lost theirs, or whose link reached someone it shouldn't have. Their
 * earlier link, and any RFP link of theirs still open, stop working; the new one opens everything that
 * is routed to them, for a full link lifetime. Refused when nothing is waiting for them.
 */
export function remakePage(db: Db, input: { person_id: string; actor_id: string; now?: Date }): PageActResult {
  const now = input.now ?? new Date();
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make the link." };
  if (!openItemCount(db, input.person_id)) return { ok: false, message: "Nothing is waiting for them, so they need no link." };
  return db.transaction(() => {
    const existing = openPageFor(db, input.person_id);
    if (existing) revoke(db, existing, input.actor_id, now);
    const stopped_desks = stopDesks(db, input.person_id, input.actor_id, now);
    const { page, token } = newPage(db, { person_id: input.person_id, created_by: input.actor_id, now, replaces: existing });
    return { ok: true as const, page, token, path: reviewPath(token), stopped_desks };
  });
}

/**
 * Stops the person's link at once, with any RFP link of theirs still open. Nothing routed to them is
 * withdrawn: their questions stay out, and the next thing routed to them makes a new link.
 */
export function stopPage(db: Db, input: { person_id: string; actor_id: string; now?: Date }): { ok: true; stopped_desks: number } | { ok: false; message: string } {
  const now = input.now ?? new Date();
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to stop the link." };
  const existing = openPageFor(db, input.person_id);
  const open = db.select({ id: expert_desks.desk_id }).from(expert_desks).where(and(eq(expert_desks.person_id, input.person_id), eq(expert_desks.status, "open"))).all().length;
  if (!existing && !open) return { ok: false, message: "They have no expert link to stop." };
  return db.transaction(() => {
    if (existing) {
      revoke(db, existing, input.actor_id, now);
      pageEvent(db, { ...existing, status: "revoked" }, "expert_page.stopped", input.actor_id, {});
    }
    return { ok: true as const, stopped_desks: stopDesks(db, input.person_id, input.actor_id, now) };
  });
}

/** What a person's expert link is, for their row on People: whether it opens, until when, and what is waiting. */
export interface PageSummary {
  state: "open" | "lapsed" | "none";
  expires_at: string | null;
  waiting: number;
  /** The person holds an RFP link from before D-273 and no link across RFPs. */
  rfp_links: number;
}

export function pageSummary(db: Db, person_id: string, now: Date = new Date()): PageSummary {
  const page = openPageFor(db, person_id);
  const desks = db.select().from(expert_desks).where(and(eq(expert_desks.person_id, person_id), eq(expert_desks.status, "open"))).all();
  return {
    state: !page ? "none" : pageLapsed(page, now) ? "lapsed" : "open",
    expires_at: page?.expires_at ?? null,
    waiting: openItemCount(db, person_id),
    rfp_links: desks.filter((d) => new Date(d.expires_at).getTime() > now.getTime()).length,
  };
}

/** Either kind of expert link a token opens: one RFP's (D-212), or the person's across RFPs (D-273). */
export type ExpertLink =
  | { kind: "desk"; person_id: string; rfp_id: string; status: "open" | "revoked"; expires_at: string; created_by: string }
  | { kind: "page"; person_id: string; rfp_id: null; status: "open" | "revoked"; expires_at: string; created_by: string };

export function expertLinkByToken(db: Db, token: string): ExpertLink | null {
  const desk = deskByToken(db, token);
  if (desk) return { kind: "desk", person_id: desk.person_id, rfp_id: desk.rfp_id, status: desk.status, expires_at: desk.expires_at, created_by: desk.created_by };
  const page = pageByToken(db, token);
  if (page) return { kind: "page", person_id: page.person_id, rfp_id: null, status: page.status, expires_at: page.expires_at, created_by: page.created_by };
  return null;
}

/** The link reaches an item of this person's on this RFP: an RFP link only its own RFP, the person's link every RFP. */
export const linkCovers = (link: ExpertLink, item: { person_id: string; rfp_id: string }) => link.person_id === item.person_id && (link.rfp_id === null || link.rfp_id === item.rfp_id);

/** The RFPs anything has been routed to the person on, as the link groups them. */
export function pageRfps(db: Db, person_id: string): Array<{ rfp_id: string; name: string; due: string | null; zone: string | null }> {
  const fromItems = db
    .selectDistinct({ rfp_id: review_requests.rfp_id })
    .from(review_requests)
    .where(and(eq(review_requests.reviewer_person_id, person_id), inArray(review_requests.target_type, DESK_TARGETS as never[]), inArray(review_requests.status, ["open", "completed"])))
    .all()
    .map((r) => r.rfp_id)
    .filter((id): id is string => !!id);
  const fromDocs = db.selectDistinct({ rfp_id: expert_documents.rfp_id }).from(expert_documents).where(eq(expert_documents.person_id, person_id)).all().map((r) => r.rfp_id);
  const ids = [...new Set([...fromItems, ...fromDocs])];
  if (!ids.length) return [];
  return db
    .select({ rfp_id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name, due: rfp_opportunities.submission_deadline, zone: rfp_opportunities.submission_timezone })
    .from(rfp_opportunities)
    .where(inArray(rfp_opportunities.rfp_id, ids))
    .all();
}

/** D-341. The one place a sealed link opens: a value copied to another row does not. */
const linkContext = (page_id: string) => `expert_pages.token:${page_id}`;

/** D-341. Who last copied the person's link, and when; never the link. */
export function lastCopy(db: Db, page_id: string): { by: string; at: string } | null {
  const e = db
    .select({ by: workflow_events.actor_id, at: workflow_events.event_at })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "expert_page.link_copied"), eq(workflow_events.related_object_id, page_id)))
    .orderBy(desc(workflow_events.event_at))
    .get();
  return e ? { by: e.by, at: e.at } : null;
}

/** Why Signet cannot show a person's link: none yet, it stopped or expired, it was not kept, or the key cannot open it. */
export type CopyRefused = "none" | "stopped" | "expired" | "not_kept" | "cannot_open";

export type CopyResult =
  | { ok: true; path: string; expires_at: string; made_by: string; made_at: string; last_copy: { by: string; at: string } | null }
  | { ok: false; reason: CopyRefused };

/**
 * D-341. A writer or super admin copies an expert's link again, from People. It works only for a link that
 * still opens and was kept sealed; anything else says why, and the way on is New link. Each copy records
 * `expert_page.link_copied`, with who and when and never the link, so People can say who last copied it.
 */
export function copyPageLink(db: Db, input: { person_id: string; actor_id: string; now?: Date }): CopyResult {
  const now = input.now ?? new Date();
  const page = db.select().from(expert_pages).where(eq(expert_pages.person_id, input.person_id)).orderBy(desc(expert_pages.created_at)).get();
  if (!page) return { ok: false, reason: "none" };
  if (page.status === "revoked") return { ok: false, reason: "stopped" };
  if (pageLapsed(page, now)) return { ok: false, reason: "expired" };
  if (!page.token_sealed || !isSealed(page.token_sealed)) return { ok: false, reason: "not_kept" };
  let token: string;
  try {
    token = openSecret(page.token_sealed, linkContext(page.page_id));
  } catch (e) {
    if (e instanceof SecretUnavailable) return { ok: false, reason: "cannot_open" };
    throw e;
  }
  // A sealed value that opens to some other link is never shown.
  if (hashToken(token) !== page.token_hash) return { ok: false, reason: "cannot_open" };
  const last_copy = lastCopy(db, page.page_id);
  pageEvent(db, page, "expert_page.link_copied", input.actor_id, {});
  return { ok: true, path: reviewPath(token), expires_at: page.expires_at, made_by: page.created_by, made_at: page.created_at, last_copy };
}

/**
 * D-470. A send that puts work on a link the expert already has makes no new link, so the sender used to be told to go to
 * People for it. Now the send hands that kept link back, as Copy link does (D-341, recorded as a copy). Only for someone who
 * sees the link: `sees` is `seesLink(ctx)`, the one rule `runAction` also uses to take tokens out of a result (the act's own
 * button, or the maker of an Ask card pressing it). It is checked before the copy, so a copy is recorded only when shown.
 * Null when the link cannot be shown (not kept, stopped, ended), and the send's words then point to People › Expert links.
 */
export function linkAgain(db: Db, input: { person_id: string; actor_id: string; sees: boolean; now?: Date }): { path: string; expires_at: string; again: true } | null {
  if (!input.sees) return null;
  const r = copyPageLink(db, { person_id: input.person_id, actor_id: input.actor_id, now: input.now });
  return r.ok ? { path: r.path, expires_at: r.expires_at, again: true } : null;
}

/**
 * D-341. Link previews (Teams, Outlook, Slack and the like) fetch a link when it is pasted: that is not the
 * expert opening it, so People does not count it.
 */
export const isLinkPreview = (userAgent: string | null): boolean =>
  !userAgent || /bot\b|crawler|spider|preview|SkypeUriPreview|Teams|Microsoft Office|Outlook|facebookexternalhit|WhatsApp|Slack|Discord|Google-?(Safety|InspectionTool)|HeadlessChrome/i.test(userAgent);

/** D-341. The person opened their link: a date for People, at most once an hour, and nothing else changes. */
export function markPageOpened(db: Db, page: PageRow, now: Date = new Date()) {
  if (page.last_opened_at && now.getTime() - new Date(page.last_opened_at).getTime() < 60 * 60 * 1000) return;
  db.update(expert_pages).set({ last_opened_at: now.toISOString() }).where(eq(expert_pages.page_id, page.page_id)).run();
}
