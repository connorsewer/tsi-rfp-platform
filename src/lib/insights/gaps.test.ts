import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { domain_owners, people, requirements, response_items, retrieval_snapshots, rfp_opportunities } from "@/lib/domain/schema";
import { libraryGaps } from "./gaps";

describe("libraryGaps", () => {
  it("groups unanswerable questions by subject area and drops them once an answer is approved", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI collections", issuer_name: "SGI" }).returning().get();
    const q = (i: number, text: string) =>
      db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: text, normalized_requirement: text, category: "general", source_label: `5.${i + 1}` }).returning().get();
    const snap = (req: { requirement_id: string }, n: number, at: string) =>
      db
        .insert(retrieval_snapshots)
        .values({
          retrieval_snapshot_id: `${req.requirement_id}-${at}`,
          rfp_id: rfp.rfp_id,
          requirement_id: req.requirement_id,
          query: "q",
          source_set: Array.from({ length: n }, (_, k) => ({ content_item_id: `c${k}`, content_hash: "h", rank: k, lexical_rank: k, score: null, title: "t", trust_status: "approved_trusted", usage_count: null })),
          created_at: at,
        })
        .run();

    const pen = q(0, "Describe your penetration testing and encryption program.");
    const soc = q(1, "Provide your SOC 2 report and encryption controls.");
    const fixed = q(2, "Describe your encryption key management.");
    const later = q(3, "Describe your firewall and encryption program.");
    const sent = q(4, "Describe your pricing model.");
    snap(pen, 0, "2026-09-20T00:00:00Z");
    snap(soc, 0, "2026-09-20T00:00:00Z");
    snap(fixed, 0, "2026-09-20T00:00:00Z");
    db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: fixed.requirement_id, response_text: "From the expert.", status: "approved" }).run();
    // Empty once, then found a source.
    snap(later, 0, "2026-09-19T00:00:00Z");
    snap(later, 2, "2026-09-21T00:00:00Z");
    db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: sent.requirement_id, response_text: "Rates vary.", status: "needs_source" }).run();

    const person = db.insert(people).values({ name: "Maya Chen" }).returning().get();
    db.insert(domain_owners).values({ domain: "information_security", person_id: person.person_id, role_type: "primary" }).run();

    const gaps = libraryGaps(db);
    const sec = gaps.find((g) => g.domain === "information_security")!;
    expect(sec.count).toBe(2);
    expect(sec.covered_by).toBe("Maya Chen");
    expect(sec.questions.map((x) => x.label).sort()).toEqual(["5.1", "5.2"]);
    const all = gaps.flatMap((g) => g.questions);
    expect(all.find((x) => x.label === "5.5")?.why).toBe("sent_back");
    expect(all.map((x) => x.label)).not.toContain("5.3");
    expect(all.map((x) => x.label)).not.toContain("5.4");
  });
});
