import fs from "node:fs";
import path from "node:path";

/**
 * KB wiki reader (WO-retrieve item 3). 157 articles under
 * `knowledge/kb/wiki/current/` — `current` is a symlink, so the walk follows
 * links (recon §3). Front matter is a tiny YAML subset: quoted or bare scalars,
 * `null`, and inline arrays. No new dependency.
 * Files without an `article_id` (index.md, CLAUDE.md, log.md, ...) are not articles.
 */

export type FrontMatterValue = string | null | string[];

export interface KbArticle {
  article_id: string;
  title: string;
  file: string;
  front_matter: Record<string, FrontMatterValue>;
  body: string;
}

/** Strips one layer of quotes. */
function unquote(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
}

export function parseScalar(raw: string): FrontMatterValue {
  const t = raw.trim();
  if (t === "null" || t === "~" || t === "") return null;
  if (t.startsWith("[")) {
    const inner = t.replace(/^\[/, "").replace(/\]$/, "").trim();
    if (!inner) return [];
    // Split on commas outside quotes.
    const items: string[] = [];
    let cur = "";
    let quote = "";
    for (const c of inner) {
      if (quote) {
        if (c === quote) quote = "";
        else cur += c;
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === ",") {
        items.push(cur.trim());
        cur = "";
      } else {
        cur += c;
      }
    }
    if (cur.trim()) items.push(cur.trim());
    return items.filter((s) => s !== "");
  }
  return unquote(t);
}

/** `---` delimited front matter plus the markdown after it. */
export function parseFrontMatter(text: string): { front_matter: Record<string, FrontMatterValue>; body: string } {
  if (!text.startsWith("---")) return { front_matter: {}, body: text };
  const end = text.indexOf("\n---", 3);
  if (end === -1) return { front_matter: {}, body: text };
  const head = text.slice(text.indexOf("\n") + 1, end);
  const body = text.slice(end + 4).replace(/^\r?\n/, "");
  const front_matter: Record<string, FrontMatterValue> = {};
  for (const line of head.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon === -1 || /^\s/.test(line)) continue;
    front_matter[line.slice(0, colon).trim()] = parseScalar(line.slice(colon + 1));
  }
  return { front_matter, body };
}

/** Recursive walk that follows symlinks (`find -L` semantics). */
export function walkMarkdown(dir: string, out: string[] = [], seen = new Set<string>()): string[] {
  const real = fs.realpathSync(dir);
  if (seen.has(real)) return out;
  seen.add(real);
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = fs.statSync(full); // follows symlinks
    if (stat.isDirectory()) walkMarkdown(full, out, seen);
    else if (entry.endsWith(".md")) out.push(full);
  }
  return out;
}

export function readKbWiki(dir: string): KbArticle[] {
  const articles: KbArticle[] = [];
  for (const file of walkMarkdown(dir).sort()) {
    const { front_matter, body } = parseFrontMatter(fs.readFileSync(file, "utf8"));
    const article_id = front_matter.article_id;
    if (typeof article_id !== "string" || !article_id) continue;
    articles.push({
      article_id,
      title: typeof front_matter.title === "string" ? front_matter.title : article_id,
      file,
      front_matter,
      body: body.trim(),
    });
  }
  return articles;
}
