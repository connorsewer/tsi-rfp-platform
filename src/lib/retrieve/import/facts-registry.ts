import fs from "node:fs";

/**
 * Canonical-facts registry reader (WO-retrieve item 4). Parses the 22-row
 * markdown table in `00-1-canonical-facts-registry.md` (columns: Fact, Value,
 * Scope, Proof status, Verifier, Notes), derives `value_number`/`unit` for the
 * 18 numeric rows, then appends the demo overlay rows (D1, D3), which are
 * `source = "demo_overlay"` and pending Budish sign-off.
 * Registry rows keep `source = "registry"` and their Proof status as governance.
 */

export interface FactRow {
  fact_id: string;
  label: string;
  value_text: string;
  value_number: number | null;
  unit: string | null;
  source: "registry" | "demo_overlay";
  governance: string;
  as_of: string | null;
  note: string | null;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const SCALE: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };

/** Leading number of a value string, with its scale suffix applied. Null when the value does not start with a number. */
export function leadingNumber(value: string): { n: number; unit: string | null } | null {
  const m = /^\s*([~+-])?\s*(\$)?\s*(\d[\d,]*(?:\.\d+)?)\s*([kmbt])?\b\s*(%)?/i.exec(value);
  if (!m) return null;
  const [, sign, dollar, digits, scale, percent] = m;
  let n = Number(digits.replace(/,/g, ""));
  if (scale) n *= SCALE[scale.toLowerCase()];
  if (sign === "-") n = -n;
  // "80%+" puts the percent after the plus.
  const unit = dollar ? "USD" : percent || /^\s*[\d,.]+\s*[kmbt]?\+?\s*%/i.test(value) ? "%" : null;
  return { n, unit };
}

/** "20+ sites, 10,000+ agents" -> one row per segment; anything else -> one row. */
function splitSegments(value: string): Array<{ text: string; unit: string }> | null {
  // Split only on a comma that starts a new "<number> <unit>" segment, so the
  // thousands separator in "10,000+ agents" is left alone.
  const segs = value.split(/,\s+(?=[~+-]?\$?\d)/).map((s) => s.trim());
  if (segs.length < 2) return null;
  const out: Array<{ text: string; unit: string }> = [];
  for (const seg of segs) {
    const m = /^[~+-]?\$?\d[\d,.]*\s*[kmbt]?\+?\s*([a-z][a-z ]*)$/i.exec(seg);
    if (!m) return null;
    out.push({ text: seg, unit: m[1].trim() });
  }
  return out.length > 1 ? out : null;
}

/** Splits a markdown table row on unescaped pipes. */
function cells(line: string): string[] {
  return line
    .replace(/^\s*\|/, "")
    .replace(/\|\s*$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.replace(/\\\|/g, "|").trim());
}

export function parseFactsRegistry(markdown: string): FactRow[] {
  const lines = markdown.split(/\r?\n/);
  const rows: FactRow[] = [];
  let header: string[] | null = null;
  for (const line of lines) {
    if (!line.trim().startsWith("|")) {
      header = null;
      continue;
    }
    const c = cells(line);
    if (!header) {
      if (c.map((x) => x.toLowerCase()).includes("fact")) header = c.map((x) => x.toLowerCase());
      continue;
    }
    if (/^:?-{3,}/.test(c[0])) continue;
    const at = (name: string) => {
      const i = header!.indexOf(name);
      return i === -1 ? "" : (c[i] ?? "");
    };
    const label = at("fact");
    const value_text = at("value");
    if (!label || !value_text) continue;
    const governance = at("proof status") || "unknown";
    const note = at("notes");
    const base = {
      source: "registry" as const,
      governance,
      as_of: null,
      note: note && note !== "—" ? note : null,
    };
    const segments = splitSegments(value_text);
    if (segments) {
      for (const seg of segments) {
        const num = leadingNumber(seg.text);
        rows.push({
          fact_id: `${slug(label)}-${slug(seg.unit)}`,
          label: `${label} — ${seg.unit}`,
          value_text: seg.text,
          value_number: num?.n ?? null,
          unit: seg.unit,
          ...base,
        });
      }
      continue;
    }
    const num = leadingNumber(value_text);
    rows.push({
      fact_id: slug(label),
      label,
      value_text,
      value_number: num?.n ?? null,
      unit: num?.unit ?? null,
      ...base,
    });
  }
  return rows;
}

/**
 * Plan §5c overlay: D1 headcount and D3 certifications. Connor settled both on 2026-09-24:
 * TSI has 10,000+ employees worldwide, and holds neither ISO 27001 nor HITRUST (certification
 * is under way), so either may only be called "aligned", and even that is best left out.
 */
export function demoOverlayRows(): FactRow[] {
  const governance = "approved";
  return [
    {
      fact_id: "demo-d1-company-headcount",
      label: "Company headcount",
      value_text: "10,000+",
      value_number: 10000,
      unit: null,
      source: "demo_overlay",
      governance,
      as_of: null,
      note: "10,000+ employees worldwide (Connor, 2026-09-24); supersedes the registry's 4,900",
    },
    {
      fact_id: "demo-d3-certifications",
      label: "Certifications",
      value_text:
        "SOC 2 Type II, FISMA, NIST CSF 2.0, PCI DSS 4.0, HIPAA; ISO 27001 aligned and HITRUST aligned (neither certified; certification under way)",
      value_number: null,
      unit: null,
      source: "demo_overlay",
      governance,
      as_of: null,
      note: 'Connor, 2026-09-24: ISO 27001 and HITRUST are not held. Say "aligned" at most, and prefer leaving them out.',
    },
  ];
}

export function readFactsRegistry(file: string): FactRow[] {
  return [...parseFactsRegistry(fs.readFileSync(file, "utf8")), ...demoOverlayRows()];
}

/**
 * The registry as a fixture seeds it: the rows the overlay replaces (headcount, certifications)
 * are left out, so the fixture carries each fact once, at its settled value. The live import above
 * keeps them, next to the overlay row that replaces each one, until the KB file itself is corrected.
 */
export function fixtureRegistryRows(markdown: string): FactRow[] {
  const overlay = demoOverlayRows();
  const replaced = new Set(overlay.map((r) => r.label));
  return [...parseFactsRegistry(markdown).filter((r) => !replaced.has(r.label)), ...overlay];
}
