import { and, desc, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { expert_desks, expert_pages, people, review_requests } from "@/lib/domain/schema";
import { pageLapsed } from "./expert-page";
import { pageSections } from "./expert-page-view";
import { DESK_TARGETS } from "./review-links";

/** D-341. One expert's row in People › Expert links. */
export interface ExpertLinkRow {
  person_id: string;
  name: string;
  department: string | null;
  /** Their link across RFPs: works, expired, stopped, or none yet (with older RFP links that may still open). */
  state: "open" | "lapsed" | "stopped" | "none";
  /** When it stops working, stopped working, or was stopped. */
  at: string | null;
  waiting: number;
  /** The RFPs anything waiting is on. */
  rfps: number;
  /** Older RFP links (D-212) of theirs that still open. */
  rfp_links: number;
  /** Something is waiting and no link of theirs opens: the row asks for a new link. */
  needs_link: boolean;
  /** When their latest link was last opened; null when it never was, or they have none. */
  last_opened: string | null;
  /** Signet keeps their latest link (D-341), so it records when it was opened: false for links made before. */
  kept: boolean;
  /** Everything asked of them still open, as New link counts it (the row's `waiting` counts it as the page does). */
  open_items: number;
}

/**
 * Everyone anything was ever sent to on an expert link, for People › Expert links: rows that need a new
 * link first, then the most waiting, then by name. Reads only.
 */
export function expertLinkRows(db: Db, now: Date = new Date()): ExpertLinkRow[] {
  const routed = db
    .select({ person_id: review_requests.reviewer_person_id, rfp_id: review_requests.rfp_id, status: review_requests.status })
    .from(review_requests)
    .where(and(inArray(review_requests.target_type, DESK_TARGETS as never[]), inArray(review_requests.status, ["open", "completed"])))
    .all();
  const pages = db.select().from(expert_pages).orderBy(desc(expert_pages.created_at)).all();
  const desks = db.select({ person_id: expert_desks.person_id, rfp_id: expert_desks.rfp_id, status: expert_desks.status, expires_at: expert_desks.expires_at }).from(expert_desks).all();
  const ids = [...new Set([...routed.map((r) => r.person_id), ...pages.map((p) => p.person_id), ...desks.map((d) => d.person_id)])];
  if (!ids.length) return [];
  const who = new Map(db.select({ id: people.person_id, name: people.name, department: people.department }).from(people).where(inArray(people.person_id, ids)).all().map((p) => [p.id, p] as const));
  const rows = ids.flatMap((id): ExpertLinkRow[] => {
    const p = who.get(id);
    if (!p) return [];
    const open = routed.filter((r) => r.person_id === id && r.status === "open");
    const latest = pages.find((g) => g.person_id === id) ?? null;
    const opening = desks.filter((d) => d.person_id === id && d.status === "open" && new Date(d.expires_at).getTime() > now.getTime());
    const state: ExpertLinkRow["state"] = !latest ? "none" : latest.status === "revoked" ? "stopped" : pageLapsed(latest, now) ? "lapsed" : "open";
    // An older RFP link opens only its own RFP's items: something waiting on another RFP still needs a new link.
    const reachable = (rfp_id: string | null) => state === "open" || opening.some((d) => d.rfp_id === rfp_id);
    // What waits, counted as the page counts it: a document sent whole is one thing, and a changed answer is not waiting.
    const sections = open.length ? pageSections(db, { person_id: id }, "", now, { base: "" }).filter((s) => s.things) : [];
    const at = !latest ? null : state === "stopped" ? latest.revoked_at : latest.expires_at;
    return [
      {
        person_id: id,
        name: p.name,
        department: p.department,
        state,
        at,
        waiting: sections.reduce((n, s) => n + s.things, 0),
        rfps: sections.length,
        rfp_links: opening.length,
        needs_link: open.some((r) => !reachable(r.rfp_id)),
        last_opened: latest?.last_opened_at ?? null,
        kept: !!latest?.token_sealed,
        open_items: open.length,
      },
    ];
  });
  return rows.sort((a, b) => Number(b.needs_link) - Number(a.needs_link) || b.waiting - a.waiting || a.name.localeCompare(b.name));
}
