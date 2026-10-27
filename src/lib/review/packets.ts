import { and, eq, inArray, isNull } from "drizzle-orm";
import { withCurrentProof } from "@/lib/governance/registry";
import type { Db } from "@/lib/domain/db";
import { domain_owners, people, requirements, response_items, rfp_opportunities, source_references } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { usualDueAt } from "./due-choice";
import type { ResponseItemRow } from "./states";
import { encode, flagLines, type GovEncoding } from "@/lib/tsi/governance-map";

/**
 * WO-review item 4. BR-016: a reviewer's packet holds the items assigned to
 * them and nothing else. Read-only — building a packet is not a state change.
 */

export interface PacketItem {
  response_item: ResponseItemRow;
  requirement: typeof requirements.$inferSelect;
  /** The reviewer's domains that this answer asked for. */
  matched_domains: string[];
  /** Verbatim from the draft: what this reviewer is being asked to confirm. */
  requested_action: string[];
  /** The library items the answer was written from, and anything governance flagged. */
  evidence: EvidenceLine[];
}

/** One line of a packet's evidence in plain words, with the chip a check shows everywhere else. Never the engine's verdict ("RED:"). */
export interface EvidenceLine {
  chip: GovEncoding | null;
  text: string;
  /** Folded lines' entries, listed under the sentence. */
  items?: string[];
}

/** The line as one sentence, for a reader without chips (Ask, a printout). */
export const evidenceWords = (e: EvidenceLine) => `${e.chip ? `${e.chip.label}: ` : ""}${e.text}${e.items ? ` ${e.items.map((i) => `\u201c${i}\u201d`).join("; ")}.` : ""}`;

export interface ReviewerPacket {
  person_id: string;
  name: string;
  department: string | null;
  domains: string[];
  due_at: string | null;
  items: PacketItem[];
}

/** "Information Security and application owner: confirm…" matches `information_security`. */
const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function reviewMentionsDomain(review: string, domain: string): boolean {
  return normalize(review).includes(normalize(domain));
}

export function domainsFor(db: Db, person_id: string): string[] {
  return [
    ...new Set(
      db
        .select()
        .from(domain_owners)
        .where(and(eq(domain_owners.person_id, person_id), isNull(domain_owners.effective_to)))
        .all()
        .map((o) => o.domain),
    ),
  ];
}

export function reviewerPacket(db: Db, rfp_id: string, person_id: string): ReviewerPacket | null {
  const person = db.select().from(people).where(eq(people.person_id, person_id)).get();
  if (!person) return null;
  const domains = domainsFor(db, person_id);
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();

  // A review clock of its own, never later than the submission deadline.
  const asked = usualDueAt(policy.sme.default_question_due_days.value);
  const due_at = rfp?.submission_deadline && rfp.submission_deadline < asked ? rfp.submission_deadline : asked;

  const reqs = new Map(
    db
      .select()
      .from(requirements)
      .where(eq(requirements.rfp_id, rfp_id))
      .all()
      .map((r) => [r.requirement_id, r] as const),
  );
  const items = db.select().from(response_items).where(eq(response_items.rfp_id, rfp_id)).all();
  const proof = withCurrentProof(db);
  const latest = new Map<string, ResponseItemRow>();
  for (const item of items) if ((latest.get(item.requirement_id)?.version ?? 0) < item.version) latest.set(item.requirement_id, item);

  const packetItems = [...latest.values()].flatMap<PacketItem>((response_item) => {
    const requirement = reqs.get(response_item.requirement_id);
    if (!requirement) return [];
    const requested_action = response_item.required_domain_reviews.filter((review) => domains.some((d) => reviewMentionsDomain(review, d)));
    if (requested_action.length === 0) return [];
    const matched_domains = domains.filter((d) => requested_action.some((review) => reviewMentionsDomain(review, d)));
    const refs = response_item.source_reference_ids.length
      ? db.select().from(source_references).where(inArray(source_references.source_reference_id, response_item.source_reference_ids)).all()
      : [];
    return [
      {
        response_item,
        requirement,
        matched_domains,
        requested_action,
        evidence: [
          ...refs.map((r) => ({ chip: null, text: `Source: ${r.locator_value}` })),
          ...flagLines(proof(response_item.governance_flags).filter((f) => f.verdict !== "green")),
          ...response_item.unsupported_inferences.map((i) => ({ chip: encode("citation", "red"), text: i })),
        ],
      },
    ];
  });

  return { person_id, name: person.name, department: person.department, domains, due_at, items: packetItems };
}

/**
 * Who has anything waiting on this RFP, for the packet picker.
 * ponytail: builds every packet to count them. 54 people against a local SQLite
 * file; make it one grouped query if the roster ever reaches the thousands.
 */
export function reviewersWithPackets(db: Db, rfp_id: string): Array<{ person_id: string; name: string; department: string | null; item_count: number }> {
  const roster = db.select().from(people).all();
  return roster
    .map((p) => ({ person_id: p.person_id, name: p.name, department: p.department, item_count: reviewerPacket(db, rfp_id, p.person_id)?.items.length ?? 0 }))
    .filter((r) => r.item_count > 0)
    .sort((a, b) => b.item_count - a.item_count || a.name.localeCompare(b.name));
}
