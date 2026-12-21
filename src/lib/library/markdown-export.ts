import JSZip from "jszip";
import type { Db } from "@/lib/domain/db";
import { rawClient } from "@/lib/retrieve/fts";
import { filterClauses } from "@/lib/retrieve/search";
import { plainText } from "@/lib/text/rich";
import { restrictedOf, restrictedWords } from "./restricted";
import { sentSinceCached, usedOf } from "./used";

/**
 * D-153 (knowledge base plan step 6). The Library as plain Markdown files, one per usable entry,
 * each opening with a front-matter block that says where the answer came from, who stands behind
 * it, how far it is trusted, when it was last reviewed and used, and when it was true. Any tool
 * can read it without the app: another search index, an agent's notes folder, a wiki built by a
 * model, or a future vendor. The app stays the source of truth; this is a copy.
 *
 * Entries drafting may not use (rejected, archived, superseded, folded copies) stay out, and so do
 * restricted entries unless asked for, since a copy travels further than the app does.
 */

export interface MarkdownExport {
  buffer: Buffer;
  file_name: string;
  entries: number;
  restricted_left_out: number;
}

interface Row {
  id: string;
  title: string;
  body: string;
  trust: string;
  lob: string;
  topics: string;
  origin: string;
  origin_ref: string | null;
  version: number;
  usage_count: number | null;
  last_used_at: string | null;
  last_reviewed_at: string | null;
  next_review_due_at: string | null;
  owner: string | null;
  content_hash: string;
  created_at: string | null;
  metadata: string;
}

/** A YAML scalar: quoted when it would otherwise read as something else. */
export function yamlValue(v: unknown): string {
  if (v === null || v === undefined || v === "") return "null";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.length ? `[${v.map(yamlValue).join(", ")}]` : "[]";
  return JSON.stringify(String(v));
}

/** A file-safe slug from an entry title, at most 60 characters. */
export function slug(title: string): string {
  const s = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
  return s || "entry";
}

const json = <T>(text: string | null, fallback: T): T => {
  try {
    return text ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
};

export function entryMarkdown(r: Row, owner: string | null, exportedAt: string): string {
  const meta = json<Record<string, unknown>>(r.metadata, {});
  const restricted = restrictedOf(meta);
  const alternates = String(meta.alternate_questions ?? "")
    .split("\n")
    .map((a) => a.trim())
    .filter((a) => a && a !== r.title.trim());
  const front: Array<[string, unknown]> = [
    ["id", r.id],
    ["title", r.title],
    ["trust", r.trust],
    ["owner", owner],
    ["lines_of_business", json<string[]>(r.lob, [])],
    ["topics", json<string[]>(r.topics, [])],
    ["origin", r.origin],
    ["origin_ref", r.origin_ref],
    ["version", r.version],
    // Knowledge base plan step 3 fills these from the source (a proposal's submission date, a policy's effective date).
    ["as_of", meta.as_of ?? null],
    ["valid_until", meta.valid_until ?? null],
    ["last_reviewed", r.last_reviewed_at],
    // D-576: an entry on Never has no next review, whatever date is stored on it.
    ["next_review_due", r.next_review_due_at],
    ["times_used", r.usage_count],
    ["last_used", r.last_used_at],
    ["added", r.created_at],
    ["restricted", restricted ? restrictedWords(restricted) : null],
    ["content_hash", r.content_hash],
    ["exported", exportedAt],
  ];
  const lines = ["---", ...front.map(([k, v]) => `${k}: ${yamlValue(v)}`), "---", "", `# ${r.title.replace(/\s+/g, " ").trim()}`, ""];
  if (alternates.length) lines.push("Also asked as:", "", ...alternates.map((a) => `- ${a.replace(/\s+/g, " ")}`), "");
  lines.push(plainText(r.body).trim(), "");
  return lines.join("\n");
}

const README = (count: number, exportedAt: string, leftOut: number, withRestricted: boolean) => `# TSI Library export

${count} answers from the Signet Library, exported ${exportedAt}. One Markdown file per answer, in a folder per topic.

Each file opens with a front-matter block:

- \`trust\`: how far a person has vouched for it (approved_trusted, approved_with_conditions, imported_unreviewed, stale, review_needed).
- \`owner\`: the expert who keeps it true.
- \`origin\` and \`origin_ref\`: where it came from.
- \`as_of\` and \`valid_until\`: when it was true, when known.
- \`last_reviewed\`, \`times_used\`, \`last_used\`: the evidence behind it.
- \`restricted\`: why it needs care before it is sent, if it does.

The app is the source of truth. This copy is for other tools to read.
${withRestricted ? "Restricted answers are included." : leftOut ? `${leftOut} restricted answers are left out.` : ""}
`;

export async function libraryMarkdownZip(db: Db, opts: { includeRestricted?: boolean; now?: Date } = {}): Promise<MarkdownExport> {
  const exportedAt = (opts.now ?? new Date()).toISOString();
  const { where, params } = filterClauses({ usableOnly: true });
  const client = rawClient(db);
  const rows = client
    .prepare(
      `SELECT c.content_item_id AS id, c.title, c.content_text_or_reference AS body, c.trust_status AS trust,
              c.line_of_business_tags AS lob, c.domain_tags AS topics, c.origin, c.origin_ref, c.version,
              c.usage_count, c.last_used_at, c.last_reviewed_at, CASE WHEN c.review_cadence = 'never' THEN NULL ELSE c.next_review_due_at END AS next_review_due_at, c.owner_id AS owner,
              c.content_hash, c.created_at, c.metadata
       FROM content_items c WHERE ${where.join(" AND ")} ORDER BY c.title`,
    )
    .all(...params) as Row[];
  // D-256: times_used is Responsive's count plus each bid sent since, the Library's Used.
  const sent = sentSinceCached(db);
  for (const r of rows) {
    const use = usedOf(r, sent.get(r.id));
    r.usage_count = use.total || r.usage_count;
    r.last_used_at = use.last;
  }
  const names = new Map((client.prepare("SELECT person_id AS id, name FROM people").all() as Array<{ id: string; name: string }>).map((p) => [p.id, p.name]));

  const zip = new JSZip();
  const used = new Set<string>();
  let count = 0;
  let leftOut = 0;
  for (const r of rows) {
    if (!opts.includeRestricted && restrictedOf(json(r.metadata, {}))) {
      leftOut++;
      continue;
    }
    const topic = json<string[]>(r.topics, [])[0] ?? "no-topic";
    let file = `${slug(topic)}/${slug(r.title)}-${r.id.slice(0, 8)}.md`;
    for (let n = 2; used.has(file); n++) file = `${slug(topic)}/${slug(r.title)}-${r.id.slice(0, 8)}-${n}.md`;
    used.add(file);
    zip.file(file, entryMarkdown(r, r.owner ? names.get(r.owner) ?? r.owner : null, exportedAt));
    count++;
  }
  zip.file("README.md", README(count, exportedAt, leftOut, !!opts.includeRestricted));
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return { buffer, file_name: `tsi-library-${exportedAt.slice(0, 10)}.zip`, entries: count, restricted_left_out: leftOut };
}
