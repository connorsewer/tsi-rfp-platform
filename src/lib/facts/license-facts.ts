import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, facts_registry } from "@/lib/domain/schema";
import { addFact, isDay, setFactOwner } from "./stewardship";

/**
 * D-640. One fact per license from a Library entry that holds a licensing matrix as a pipe table (a header row, then one
 * row per license): the fact's value is the license number, its valid-through day the license's end date, so its next
 * check is the day it runs out. The entry keeps the whole table; the facts are what a writer checks. A row TSI holds no
 * license on (exempt, not required, N/A) gets no fact. Run by `scripts/license-facts.ts`, dry run first.
 */

/** `place` is the table's first cell as written; `ends` is null for a license with no end date. */
export interface LicenseRow {
  place: string;
  number: string;
  kind: string;
  ends: string | null;
}

export type LicenseLine = { label: string; value_text: string; ends: string | null; outcome: "add" | "kept" | "refused" | "skipped"; why?: string };

const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
const column = (header: string[], re: RegExp) => header.findIndex((h) => re.test(h));
const NO_LICENSE = /exempt|not required|^n\/?a$/i;
/** A status that says TSI holds the license now; any other (pending, expired, revoked) gets no fact. */
const HELD = /^(obtained|active|held|current|issued|registered|valid)$/i;
const NO_END = /no expiration|does not expire|none/i;

/** "6/30/26", "06/30/2027" or "2027-06-30" as YYYY-MM-DD; null when it is no day. */
export function licenseDay(cell: string): string | null {
  const iso = cell.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return isDay(cell) ? cell : null;
  const m = cell.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!m) return null;
  const year = m[3].length === 2 ? `20${m[3]}` : m[3];
  const day = `${year}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return isDay(day) ? day : null;
}

/**
 * A place written in capitals reads in title case: "WESTLAND (Collection Agency)" as "Westland (Collection Agency)", "CITY OF
 * EASTON" as "City of Easton", "WESTLAND (CONSUMER)" as "Westland (Consumer)". In a name in mixed case only a first word in
 * capitals changes ("WESTLAND ABC Permit" as "Westland ABC Permit"), so a short form inside stays. A two-letter word (a state
 * code) stays in capitals.
 */
function placeWords(s: string): string {
  const title = (w: string) => (w === "OF" ? "of" : w.length <= 2 ? w : w[0] + w.slice(1).toLowerCase());
  const caps = (part: string) => /[A-Z]{3}/.test(part) && part === part.toUpperCase();
  const cut = s.indexOf("(");
  const name = cut === -1 ? s : s.slice(0, cut);
  const rest = cut === -1 ? "" : s.slice(cut);
  const named = caps(name) ? name.replace(/[A-Z]+/g, title) : name.replace(/^[A-Z]{3,}\b/, title);
  return named + (caps(rest) ? rest.replace(/[A-Z]+/g, title) : rest);
}

export const licenseLabel = (r: Pick<LicenseRow, "place" | "kind">) => `License: ${placeWords(r.place)}, ${r.kind}`;

/**
 * The rows that are licenses, and why any other row is not. Reads the first row that names a license number and an
 * expiration as the header; refuses the whole table when there is none, so a reshaped entry never makes half the facts.
 */
export function licenseRows(text: string): { rows: LicenseRow[]; skipped: Array<{ place: string; why: string }> } | { refused: string } {
  const lines = text.split("\n").filter((l) => l.includes("|") && !/^[\s|:-]+$/.test(l));
  const at = lines.findIndex((l) => /license number/i.test(l) && /expir/i.test(l));
  if (at === -1) return { refused: "The entry has no table with a License Number and an Expiration column." };
  const header = cells(lines[at]);
  const col = { number: column(header, /license number/i), kind: column(header, /authori[sz]ation type|license type/i), status: column(header, /^status$/i), ends: column(header, /expir/i) };
  const rows: LicenseRow[] = [];
  const skipped: Array<{ place: string; why: string }> = [];
  for (const line of lines.slice(at + 1)) {
    const c = cells(line);
    const place = c[0] ?? "";
    const number = c[col.number] ?? "";
    if (!place || c.length < header.length) {
      if (place) skipped.push({ place, why: "The row has fewer cells than the header." });
      continue;
    }
    if (!number || NO_LICENSE.test(number) || (col.status !== -1 && NO_LICENSE.test(c[col.status] ?? ""))) {
      skipped.push({ place, why: number || "No license number." });
      continue;
    }
    if (col.status !== -1 && !HELD.test(c[col.status] ?? "")) {
      skipped.push({ place, why: `Status "${c[col.status] ?? ""}" is not a license TSI holds.` });
      continue;
    }
    const endCell = c[col.ends] ?? "";
    const ends = licenseDay(endCell);
    if (!ends && !NO_END.test(endCell)) {
      skipped.push({ place, why: `The end date "${endCell}" is not a date.` });
      continue;
    }
    rows.push({ place, number, kind: col.kind === -1 ? "License" : c[col.kind] || "License", ends });
  }
  return { rows, skipped };
}

class RowRefused extends Error {}

/**
 * The license facts an entry's table makes: each kept by `owner_id`, dated `as_of` (the day the table says it was true) and
 * left unconfirmed, with the entry as its source. A fact whose name is already in the registry is left as it is, so a
 * second run adds nothing. Without `apply` it writes nothing and says what it would do.
 */
export function seedLicenseFacts(db: Db, input: { entry_id: string; owner_id: string; actor_id: string; as_of: string; apply: boolean }): { lines: LicenseLine[]; skipped: Array<{ place: string; why: string }> } | { refused: string } {
  if (!isDay(input.as_of)) return { refused: "--as-of needs the day the table was true, YYYY-MM-DD." };
  const entry = db.select({ title: content_items.title, body: content_items.content_text_or_reference }).from(content_items).where(eq(content_items.content_item_id, input.entry_id)).get();
  if (!entry) return { refused: `No Library entry has the id ${input.entry_id}.` };
  const read = licenseRows(entry.body ?? "");
  if ("refused" in read) return read;
  const have = new Set(db.select({ label: facts_registry.label }).from(facts_registry).all().map((f) => f.label.toLowerCase()));
  const where = `From the Library entry "${entry.title.trim().replace(/[.\s]+$/, "")}".`;
  // Two rows with the same place and kind take their numbers in their names, so neither hides the other.
  const twice = new Set(read.rows.map(licenseLabel).filter((l, i, all) => all.indexOf(l) !== i));
  const lines = read.rows.map((r): LicenseLine => {
    const label = twice.has(licenseLabel(r)) ? `${licenseLabel(r)} ${r.number}` : licenseLabel(r);
    const line = { label, value_text: r.number, ends: r.ends };
    if (have.has(label.toLowerCase())) return { ...line, outcome: "kept", why: "Already in Facts." };
    have.add(label.toLowerCase());
    if (!input.apply) return { ...line, outcome: "add" };
    // One row is one write: a refused end day takes its fact back, so a rerun never reads a dayless fact as "kept".
    try {
      db.transaction(() => {
        const added = addFact(db, { label, value_text: r.number, where, owner_id: input.owner_id, actor_id: input.actor_id, confirm: false, as_of: input.as_of, figure: false });
        if (!added.ok || !added.fact_id) throw new RowRefused(added.message);
        if (!r.ends) return;
        const set = setFactOwner(db, { fact_id: added.fact_id, owner_id: input.owner_id, backup_id: null, valid_through: r.ends, actor_id: input.actor_id });
        if (!set.ok) throw new RowRefused(set.message);
      });
    } catch (e) {
      if (e instanceof RowRefused) return { ...line, outcome: "refused", why: e.message };
      throw e;
    }
    return { ...line, outcome: "add" };
  });
  return { lines, skipped: read.skipped };
}
