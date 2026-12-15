import type { Db } from "@/lib/domain/db";
import type { GovernanceFlag } from "@/lib/domain/schema";
import { certificationCheck } from "@/lib/governance/certifications";
import { certificationSetOf, certificationsFact, readCertificationRows, type CertificationRow } from "@/lib/governance/certifications-fact";
import type { CertificationSet } from "@/lib/governance/certification-set";
import { STANDARDS } from "@/lib/governance/standards";
import { rowsFor, type FactCompany, type FactRow, type FactSubject } from "@/lib/facts/resolve";
import { textHash32 } from "@/lib/text/hash";

/**
 * The rules that decide an answer's fact links, from its words, its stored facts read and the
 * registry. Every write that keeps links (fact-links.ts, the facts check) derives them here, and the
 * backstop compares against the same. A change here or in the certification check can change which
 * links the same answers get: raise LINK_RULES (the "link rules" test in fact-links-writes.test.ts
 * fails until you do).
 */

export interface FactLink {
  fact_id: string;
  mention: string;
  claim_text: string;
  verdict: GovernanceFlag["verdict"];
}

/** The words a number flag is about: its detail opens with them in quotes. */
export const quoted = (f: GovernanceFlag) => /^"([^"]+)"/.exec(f.detail)?.[1]?.trim() ?? "";

/** Links from a facts read: figures matched to a fact (either way), and every certification claim. */
export function linksFromFlags(flags: GovernanceFlag[], certFactId: string | undefined): FactLink[] {
  const out = new Map<string, FactLink>();
  for (const f of flags) {
    // An amber links only when it is TSI's value read for a company that keeps none of its own (D-547): it is
    // about the fact, and it is never proposed as an edit. A pick the fact checker could not confirm does not link.
    if (f.kind === "number_check" && f.fact_id && (f.verdict === "green" || f.verdict === "red" || (f.verdict === "amber" && !!f.borrowed_for))) {
      const mention = quoted(f);
      if (mention) out.set(`${f.fact_id}\u0000${mention}`, { fact_id: f.fact_id, mention, claim_text: f.claim_text, verdict: f.verdict });
    } else if (f.kind === "d3_certification" && (f.fact_id ?? certFactId)) {
      // D-553: a claim links to its own standard's fact; a standard Facts says nothing about, to the old list while it is read.
      const fact_id = (f.fact_id ?? certFactId)!;
      out.set(`${fact_id}\u0000${f.claim_text}`, { fact_id, mention: f.claim_text, claim_text: f.claim_text, verdict: f.verdict });
    }
  }
  return [...out.values()];
}

/**
 * What the certification read of an answer links to, and every fact id that read can link to. With
 * one fact per standard, each mention links to its standard's fact, flagged or not, so changing one
 * standard reads again only the answers that name it (D-553).
 */
export interface CertificationRead {
  set: CertificationSet;
  /** The old list fact while it is what the check reads; claims about unlisted standards link to it. */
  list_fact_id: string | undefined;
  fact_ids: ReadonlySet<string>;
}

export function certificationRead(registry: readonly FactRow[], rows: readonly CertificationRow[], company: FactCompany | null = null): CertificationRead {
  const set = certificationSetOf(registry, rows, company);
  const ids = new Set(registry.map((r) => r.fact_id));
  const perStandard = rows.some((r) => ids.has(r.fact_id));
  const list_fact_id = perStandard ? undefined : certificationsFact(registry)?.fact_id;
  // Every certification fact, whichever company has a position on it (D-602), so a change to any of them reads its answers again.
  const fact_ids = new Set([...[...set.positions.values()].flatMap((p) => (p.fact_id ? [p.fact_id] : [])), ...rows.filter((r) => ids.has(r.fact_id)).map((r) => r.fact_id)]);
  if (list_fact_id) fact_ids.add(list_fact_id);
  return { set, list_fact_id, fact_ids };
}

/**
 * D-547, D-602: the certification read of an answer about `subject`: its company's own set (TSI
 * Canada), else TSI's. Read once per company. The one way a write reads an answer's certifications,
 * so no write reads a TSI Canada answer against TSI's set.
 */
export function certificationReads(db: Db, registry: readonly FactRow[]): (subject: FactSubject) => CertificationRead {
  const rows = readCertificationRows(db);
  const read = new Map<FactCompany | null, CertificationRead>();
  return (subject) => {
    if (!read.has(subject.company)) read.set(subject.company, certificationRead(rowsFor(db, registry, subject), rows, subject.company));
    return read.get(subject.company)!;
  };
}

/** A mention of any of these standards' words (`Standard.mention`). */
export const mentionOf = (mentions: readonly string[], flags = "gi") => new RegExp(`\\b(?:${mentions.join("|")})\\b`, flags);

/** Pure: the links an answer's certification read gives: its flags, and each clean mention of a standard that has a fact. */
export function certificationLinks(body: string, read: CertificationRead, flags: GovernanceFlag[] = certificationCheck(body, read.set)): FactLink[] {
  const links = linksFromFlags(flags, read.list_fact_id);
  const flagged = flags.filter((f) => f.kind === "d3_certification").map((f) => f.claim_text.toLowerCase());
  const seen = new Set(links.map((l) => `${l.fact_id}\u0000${l.mention.toLowerCase()}`));
  for (const s of STANDARDS) {
    const fact_id = read.set.positions.get(s.key)?.fact_id;
    if (!fact_id) continue;
    for (const hit of body.matchAll(mentionOf([s.mention]))) {
      const mention = hit[0];
      const key = `${fact_id}\u0000${mention.toLowerCase()}`;
      if (seen.has(key) || flagged.some((c) => c.includes(mention.toLowerCase()))) continue;
      seen.add(key);
      links.push({ fact_id, mention, claim_text: mention, verdict: "green" });
    }
  }
  return links;
}

/** The part of an answer's stored facts read its links come from. */
export interface StoredLinks {
  text_hash?: string;
  flags?: GovernanceFlag[];
  /** From D-085: every figure the read matched to a fact, agreeing ones too. */
  links?: FactLink[];
}

/** An answer's links: its stored facts read (figures) when it was of this text, and a fresh certification read. */
export function answerLinks(body: string, stored: StoredLinks | undefined, cert: CertificationRead): FactLink[] {
  const figures = stored && stored.text_hash === textHash32(body) ? (stored.links ?? linksFromFlags(stored.flags ?? [], undefined)).filter((l) => !cert.fact_ids.has(l.fact_id)) : [];
  return [...figures, ...certificationLinks(body, cert)];
}
