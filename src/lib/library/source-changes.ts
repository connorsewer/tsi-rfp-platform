import { and, desc, eq, inArray, ne, notInArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { content_item_versions, content_items, people, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { DONE_STATES, states } from "@/lib/rfp/lifecycle";
import { notPractice } from "@/lib/tour/practice-scope";
import { RETIRED_TRUST } from "@/lib/domain/trust-sets";

/**
 * D-029. When library text changes (a hand edit, a reviewer's edit, an accepted Word edit:
 * #13's versions), every open answer that cites it is asked for another look. An answer is
 * flagged while the newest person-made version of any entry it cites is later than both the
 * answer's own version and its approval. Redrafting, or approving it again after reading,
 * clears the flag. Imports don't count: they are the library's starting text.
 *
 * An answer is also flagged while any entry it cites is archived, replaced or rejected (audit
 * W-03): its evidence is out of circulation, so only a redraft from current sources clears it.
 */

/** Trust states that take an entry out of circulation. Mirrors OUT_OF_CIRCULATION in draft/library-used. */

/** RFPs past the point where an answer can still change. */
const SETTLED: RfpLifecycleState[] = states(DONE_STATES);

export interface SourceChange {
  /** "text": a person changed the cited text. "retired": a cited entry was archived, replaced or rejected. */
  kind: "text" | "retired";
  /** For "retired": how many of the answer's cited entries are out of circulation. */
  retired: number;
  rfp_id: string;
  rfp_name: string;
  requirement_id: string;
  label: string;
  owner_id: string | null;
  response_item_id: string;
  content_item_id: string;
  title: string;
  version: number;
  changed_at: string;
  changed_by: string | null;
}

/** Open answers whose cited library text changed after they were written or approved. Oldest change first. */
export function sourceChanges(db: Db, opts: { rfp_id?: string } = {}): SourceChange[] {
  const rfps = db
    .select({ rfp_id: rfp_opportunities.rfp_id, rfp_name: rfp_opportunities.rfp_name })
    .from(rfp_opportunities)
    // D-132: across RFPs, practice RFPs stay out; asked about one RFP, it answers for that RFP.
    .where(opts.rfp_id ? and(eq(rfp_opportunities.rfp_id, opts.rfp_id), notInArray(rfp_opportunities.lifecycle_state, SETTLED)) : and(notInArray(rfp_opportunities.lifecycle_state, SETTLED), notPractice(rfp_opportunities.rfp_id)))
    .all();
  if (!rfps.length) return [];
  const rfpName = new Map(rfps.map((r) => [r.rfp_id, r.rfp_name] as const));

  const latest = new Map<string, typeof response_items.$inferSelect>();
  for (const r of db.select().from(response_items).where(inArray(response_items.rfp_id, [...rfpName.keys()])).all()) {
    if ((latest.get(r.requirement_id)?.version ?? 0) < r.version) latest.set(r.requirement_id, r);
  }
  const answers = [...latest.values()].filter((r) => r.source_content_item_ids.length > 0);
  const cited = [...new Set(answers.flatMap((a) => a.source_content_item_ids))];
  if (!cited.length) return [];

  const retiredIds = new Set(
    db
      .select({ id: content_items.content_item_id })
      .from(content_items)
      .where(and(inArray(content_items.content_item_id, cited), inArray(content_items.trust_status, [...RETIRED_TRUST])))
      .all()
      .map((c) => c.id),
  );

  // The newest person-made version of each cited entry.
  const newest = new Map<string, typeof content_item_versions.$inferSelect>();
  for (const v of db
    .select()
    .from(content_item_versions)
    .where(and(inArray(content_item_versions.content_item_id, cited), ne(content_item_versions.via, "import")))
    .orderBy(desc(content_item_versions.version))
    .all()) {
    if (!newest.has(v.content_item_id)) newest.set(v.content_item_id, v);
  }
  if (!newest.size && !retiredIds.size) return [];

  const titled = [...new Set([...newest.keys(), ...retiredIds])];
  const titles = new Map(db.select({ id: content_items.content_item_id, title: content_items.title, version: content_items.version }).from(content_items).where(inArray(content_items.content_item_id, titled)).all().map((c) => [c.id, c] as const));
  const names = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const reqs = new Map(
    db
      .select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal, owner: requirements.proposed_domain_owner_id })
      .from(requirements)
      .where(inArray(requirements.requirement_id, answers.map((a) => a.requirement_id)))
      .all()
      .map((r) => [r.id, r] as const),
  );

  const out: SourceChange[] = [];
  for (const a of answers) {
    const seen = [a.created_at, a.owner_approved_at ?? ""].sort().at(-1)!;
    // One flag per answer: the latest change among what it cites.
    const change = a.source_content_item_ids
      .map((id) => newest.get(id))
      .filter((v): v is NonNullable<typeof v> => !!v && v.created_at > seen)
      .sort((x, y) => y.created_at.localeCompare(x.created_at))[0];
    const q = reqs.get(a.requirement_id);
    const retired = a.source_content_item_ids.filter((id) => retiredIds.has(id));
    if (retired.length) {
      const first = titles.get(retired[0]);
      out.push({
        kind: "retired",
        retired: retired.length,
        rfp_id: a.rfp_id,
        rfp_name: rfpName.get(a.rfp_id) ?? "",
        requirement_id: a.requirement_id,
        label: q?.label ?? `#${(q?.ordinal ?? 0) + 1}`,
        owner_id: q?.owner ?? null,
        response_item_id: a.response_item_id,
        content_item_id: retired[0],
        title: first?.title ?? "",
        version: first?.version ?? 1,
        changed_at: a.created_at,
        changed_by: null,
      });
      continue;
    }
    if (!change) continue;
    out.push({
      kind: "text",
      retired: 0,
      rfp_id: a.rfp_id,
      rfp_name: rfpName.get(a.rfp_id) ?? "",
      requirement_id: a.requirement_id,
      label: q?.label ?? `#${(q?.ordinal ?? 0) + 1}`,
      owner_id: q?.owner ?? null,
      response_item_id: a.response_item_id,
      content_item_id: change.content_item_id,
      title: titles.get(change.content_item_id)?.title ?? change.title,
      version: change.version,
      changed_at: change.created_at,
      changed_by: names.get(change.actor_id) ?? null,
    });
  }
  return out.sort((x, y) => x.changed_at.localeCompare(y.changed_at) || x.label.localeCompare(y.label));
}
