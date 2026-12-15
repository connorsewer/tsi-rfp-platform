import type { Db } from "@/lib/domain/db";
import { facts_registry, type GovernanceFlag } from "@/lib/domain/schema";
import { certificationCheck } from "@/lib/governance/certifications";
import type { CertificationSet } from "@/lib/governance/certification-set";
import { effectiveFacts, subjectOfEntry, type FactRow } from "@/lib/facts/resolve";
import { rawClient } from "@/lib/retrieve/fts";
import { RETIRED_TRUST } from "@/lib/domain/trust-sets";
import { textHash32 } from "@/lib/text/hash";
import { log } from "@/lib/log/logger";
import { writeLinks } from "./fact-links";
import { answerLinks, certificationReads, linksFromFlags, type FactLink } from "./fact-link-rules";
import { namedFlags, namesFact, ownWords } from "./fact-words";
import { FACTS_CHECK_RULES, keptFlags } from "./facts-flags";

/**
 * D-551. The rules a stored Library facts read is filtered by, applied again without the fact checker.
 * Two rules decide which figures an answer states, for its flags and its links alike:
 * - the words the fact checker read name the fact (fact-words.ts);
 * - a figure the registry disagrees with links to its fact only when the answer shows that red flag
 *   (`keptFlags`: the fact checker was sure, it is not a year, not one office's headcount). A
 *   disagreement the answer does not show is not counted on the fact, and does not stop its delete.
 */

export interface StoredRead {
  text_hash: string;
  at: string;
  flags: GovernanceFlag[];
  unregistered: number;
  rules?: number;
  links?: FactLink[];
}

/** What reads a fact's id as its label, and each label's own words, for one registry. */
export function wordRules(rows: FactRow[]) {
  const labels = new Map(rows.map((r) => [r.fact_id, r.label] as const));
  return { own: ownWords(effectiveFacts(rows)), labelOf: (id: string) => labels.get(id) };
}
export type WordRules = ReturnType<typeof wordRules>;

/** The words a number flag is about: its detail opens with them in quotes. */
const quoted = (f: Pick<GovernanceFlag, "detail">) => /^"([^"]+)"/.exec(f.detail)?.[1]?.trim() ?? "";

/** A fresh read: the flags the answer shows, and the figure links, from all of the read's flags. */
export function readOf(certs: GovernanceFlag[], numbers: GovernanceFlag[], rules: WordRules): { flags: GovernanceFlag[]; links: FactLink[] } {
  const named = namedFlags(numbers, rules.own, rules.labelOf);
  const shown = keptFlags(named);
  const kept = new Set(shown);
  return { flags: keptFlags([...certs, ...named]), links: linksFromFlags(named.filter((f) => f.verdict !== "red" || kept.has(f)), undefined) };
}

/** A stored read of unchanged text, filtered by the rules as they are now. No fact checker call. */
export function refiltered(prev: StoredRead, body: string, certs: CertificationSet, rules: WordRules): StoredRead {
  const numbers = prev.flags.filter((f) => f.kind === "number_check");
  const flags = keptFlags([...certificationCheck(body, certs), ...namedFlags(numbers, rules.own, rules.labelOf)]);
  const reds = new Set(flags.filter((f) => f.kind === "number_check" && f.verdict === "red" && f.fact_id).map((f) => `${f.fact_id}\u0000${quoted(f)}`));
  const links = (prev.links ?? linksFromFlags(numbers, undefined)).filter((l) => {
    const label = rules.labelOf(l.fact_id);
    if (label && !namesFact(l.claim_text, rules.own.get(label.toLowerCase()))) return false;
    return l.verdict !== "red" || reds.has(`${l.fact_id}\u0000${l.mention}`);
  });
  return { ...prev, flags, links, rules: FACTS_CHECK_RULES };
}

/**
 * Every stored read of unchanged text that an older rule set made, brought up to the rules now,
 * with its links. At start-up, so a rule change reaches the Library without anyone running the
 * facts check. Model-free; a read of text that has changed since waits for the next facts check.
 */
export function bringReadsUpToRules(db: Db): { refiltered: number } {
  const client = rawClient(db);
  const rows = client
    .prepare(
      `SELECT content_item_id AS id, coalesce(content_text_or_reference, '') AS body, content_hash AS hash, metadata AS meta, coalesce(line_of_business_tags, '[]') AS tags FROM content_items
       WHERE metadata IS NOT NULL AND json_extract(metadata, '$.facts_check') IS NOT NULL
         AND coalesce(json_extract(metadata, '$.facts_check.rules'), 0) < ? AND trust_status NOT IN (${RETIRED_TRUST.map(() => "?").join(", ")})`,
    )
    .all(FACTS_CHECK_RULES, ...RETIRED_TRUST) as Array<{ id: string; body: string; hash: string; meta: string; tags: string }>;
  if (!rows.length) return { refiltered: 0 };
  const registry = db.select().from(facts_registry).all();
  const rules = wordRules(registry);
  // D-547, D-602: each entry against its own company's certifications, as the facts check reads it.
  const certOf = certificationReads(db, registry);
  const update = client.prepare(`UPDATE content_items SET metadata = ? WHERE content_item_id = ?`);
  let n = 0;
  client.transaction(() => {
    for (const r of rows) {
      const meta = JSON.parse(r.meta) as Record<string, unknown> & { facts_check: StoredRead };
      if (meta.facts_check.text_hash !== textHash32(r.body)) continue;
      const cert = certOf(subjectOfEntry(JSON.parse(r.tags) as string[]));
      const next = refiltered(meta.facts_check, r.body, cert.set, rules);
      update.run(JSON.stringify({ ...meta, facts_check: next }), r.id);
      writeLinks(db, r.id, r.hash, answerLinks(r.body, next, cert));
      n++;
    }
  })();
  if (n) log.info("facts_check", "stored reads brought up to the facts rules", { refiltered: n, rules: FACTS_CHECK_RULES });
  return { refiltered: n };
}
