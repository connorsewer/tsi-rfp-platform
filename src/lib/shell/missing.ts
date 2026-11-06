import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, intake_events, practice_rfps, rfp_opportunities } from "@/lib/domain/schema";

/**
 * A page for a record that was never there answers 404, not the not-found page
 * at 200: the shell streams before the page can call `notFound()`, so the proxy asks first. It
 * asks only one thing, whether the key has a row, the same test the pages make (rfpFrame,
 * intakeDetailPage, loadContentDetail): a closed RFP, a converted intake item or a retired entry
 * still has its row and its page. Only page requests: the files and exports under the same
 * prefixes are route handlers that answer their own 404.
 */

/** The Library's own pages, which sit where an entry's id would. */
const CONTENT_PAGES = new Set(["changes", "export", "facts", "hits", "inbox", "owners", "review", "search", "word"]);

/** Route handlers under the three families (src/app/**\/route.ts; missing.test.ts keeps this list true). */
const HANDLERS = [
  /^\/content\/[^/]+\/(file|word|image\/[^/]+)$/,
  /^\/intake\/[^/]+\/file\/[^/]+$/,
  /^\/rfps\/[^/]+\/(decision\/exceptions|decision\/summary\/file|drafting\/proposal\/file|export\/crm|export\/package|export\/portal|export\/questionnaire\/[^/]+|export\/word|export\/changes\/[^/]+\/picture\/[^/]+|submission\/matrix|requirements\/(file|passages)\/[^/]+|requirements\/gates-export|exhibits\/file\/[^/]+|expert-files\/[^/]+)$/,
];

type Family = "rfp" | "intake" | "content";

/** The record a page path names, or null when the path isn't a record's page. */
export function recordOf(pathname: string): { family: Family; id: string } | null {
  const path = pathname.replace(/\/+$/, "");
  if (HANDLERS.some((h) => h.test(path))) return null;
  const m = /^\/(rfps|intake|content)\/([^/]+)/.exec(path);
  if (!m) return null;
  let id: string;
  try {
    id = decodeURIComponent(m[2]);
  } catch {
    return null;
  }
  if (m[1] === "content" && CONTENT_PAGES.has(id)) return null;
  return { family: m[1] === "rfps" ? "rfp" : m[1] === "intake" ? "intake" : "content", id };
}

/**
 * D-132. A practice RFP shows only to the person working it, and not to them once it is retired.
 * To anyone else its pages read exactly as an RFP that was never there.
 */
export function hiddenRfp(db: Db, rfpId: string, actorId: string | null): boolean {
  const p = db.select({ actor: practice_rfps.actor_id, retired: practice_rfps.retired_at }).from(practice_rfps).where(eq(practice_rfps.rfp_id, rfpId)).get();
  return !!p && (!!p.retired || p.actor !== actorId);
}

/** The RFP id a path under /rfps/<id> names, page or route handler alike. */
function rfpSegment(pathname: string): string | null {
  const m = /^\/rfps\/([^/]+)/.exec(pathname);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

/** True when the path is a record's page and no row has that key, or any path under a practice RFP this person can't see. */
export function missingRecord(db: Db, pathname: string, actorId: string | null): boolean {
  // A hidden practice RFP's downloads and exports answer the same 404 as its pages, before the handlers are left to their own.
  const under = rfpSegment(pathname);
  if (under !== null && hiddenRfp(db, under, actorId)) return true;
  const record = recordOf(pathname);
  if (!record) return false;
  const { family, id } = record;
  const row =
    family === "rfp"
      ? db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, id)).get()
      : family === "intake"
        ? db.select({ id: intake_events.intake_event_id }).from(intake_events).where(eq(intake_events.intake_event_id, id)).get()
        : db.select({ id: content_items.content_item_id }).from(content_items).where(eq(content_items.content_item_id, id)).get();
  return !row;
}

/**
 * The address the not-found page draws its shell for (proxy.ts sends it as x-asked-path). A missing
 * record's own request names itself; on the rewritten /_missing request one that came with it counts
 * only if it names a record this person can't see, so nobody can steer the shell by sending it.
 */
export function askedPath(db: Db, pathname: string, sent: string | null, missing: boolean, actorId: string | null): string | null {
  if (missing) return pathname;
  return pathname === "/_missing" && sent && missingRecord(db, sent, actorId) ? sent : null;
}
