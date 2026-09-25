import { createHash } from "node:crypto";
import { csvCell } from "@/lib/export/csv";
import type { EvalPair, Expected } from "./judge-eval";

/**
 * AI plan phase 2.3. Connor's labeled set for the sentence check: real (sentence, passage) pairs
 * from answers the app drafted, sampled once into a sheet he fills in a spreadsheet. One row per
 * pair; `supported` is the only column he has to fill.
 *
 *   id,claim,passage,supported,note,source
 *   p-3f9a1c0e,"TSI has 14 offices in the US.","TSI operates 14 offices ...",yes,,Company overview
 *   p-8b21d4aa,"We encrypt data with AES-256.","Data at rest is encrypted ...",contradicts,says AES-128,Encryption
 *
 * `supported`: yes (the passage says it), no (the passage doesn't say it), or contradicts (the
 * passage says the opposite). A blank row is skipped, so the sheet can be labeled a bit at a time.
 * A JSON-lines file with the same keys reads the same way.
 */

export const LABEL_COLUMNS = ["id", "claim", "passage", "supported", "note", "source"] as const;
export type LabelRow = Record<(typeof LABEL_COLUMNS)[number], string>;

/** RFC 4180 CSV: quoted fields, doubled quotes, newlines inside quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** yes / no / contradicts, as a person might type them. Null when blank or unreadable. */
export function readSupported(value: string): Expected | null {
  const v = value.trim().toLowerCase();
  if (["yes", "y", "true", "1", "supports", "supported"].includes(v)) return "supports";
  if (["no", "n", "false", "0", "says_nothing", "not supported"].includes(v)) return "says_nothing";
  if (["contradicts", "contradicted", "opposite", "wrong"].includes(v)) return "contradicts";
  return null;
}

export interface LabeledPairs {
  pairs: EvalPair[];
  /** Rows with `supported` still blank. */
  unlabeled: number;
  /** Rows that couldn't be read, with the reason, e.g. "row 12: supported reads 'maybe'". */
  problems: string[];
}

/** Reads a labeled sheet (.csv) or JSON-lines file (.jsonl) into eval pairs. */
export function readLabeledPairs(text: string, filename: string): LabeledPairs {
  const records: Array<{ line: number; row: Partial<LabelRow> }> = [];
  if (/\.jsonl?$/i.test(filename)) {
    text.split("\n").forEach((l, i) => {
      if (!l.trim()) return;
      const o = JSON.parse(l) as Record<string, unknown>;
      // The built pairs file (judge-pairs.jsonl) carries `expected` and `source_passage`; a label file carries `supported` and `passage`.
      records.push({ line: i + 1, row: { id: str(o.id), claim: str(o.claim), passage: str(o.passage ?? o.source_passage), supported: str(o.supported ?? o.expected), note: str(o.note), source: str(o.source ?? o.origin) } });
    });
  } else {
    const [header, ...rest] = parseCsv(text);
    const col = new Map((header ?? []).map((h, i) => [h.trim().toLowerCase(), i] as const));
    for (const need of ["claim", "passage", "supported"]) if (!col.has(need)) throw new Error(`${filename}: no "${need}" column. The first row should read ${LABEL_COLUMNS.join(",")}.`);
    rest.forEach((cells, i) => {
      const get = (k: string) => (col.has(k) ? (cells[col.get(k)!] ?? "") : "");
      records.push({ line: i + 2, row: { id: get("id"), claim: get("claim"), passage: get("passage"), supported: get("supported"), note: get("note"), source: get("source") } });
    });
  }

  const out: LabeledPairs = { pairs: [], unlabeled: 0, problems: [] };
  for (const { line, row } of records) {
    const claim = row.claim?.trim() ?? "";
    const passage = row.passage?.trim() ?? "";
    if (!row.supported?.trim()) {
      out.unlabeled++;
      continue;
    }
    const expected = readSupported(row.supported);
    if (!expected) out.problems.push(`row ${line}: supported reads "${row.supported}"; write yes, no or contradicts`);
    else if (!claim || !passage) out.problems.push(`row ${line}: the claim or the passage is empty`);
    else out.pairs.push({ id: row.id?.trim() || pairId(claim, passage), claim, source_passage: passage, expected, origin: row.note?.trim() ? `label: ${row.note.trim()}` : "label" });
  }
  return out;
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/** A stable id for a pair, so a re-sample keeps the ids of pairs already in the sheet. */
export function pairId(claim: string, passage: string): string {
  return `p-${createHash("sha256").update(`${claim}\n${passage}`).digest("hex").slice(0, 8)}`;
}

export function toLabelCsv(rows: Array<Partial<LabelRow>>): string {
  return [LABEL_COLUMNS.join(","), ...rows.map((r) => LABEL_COLUMNS.map((c) => csvCell(r[c] ?? "")).join(","))].join("\n") + "\n";
}

export interface CandidatePair {
  claim: string;
  passage: string;
  /** The entry's title, shown to the labeler. */
  source: string;
  /** What the check showed for this sentence, used only to spread the sample. Never written to the sheet. */
  verdict: "green" | "amber" | "red" | null;
}

/**
 * Picks up to `n` distinct pairs, deterministically, spread over what the check showed: at least a
 * third not green where the drafts have them, since a sample of green reads alone can't measure a
 * wrong green. Order within each group comes from a hash of the pair, not from the database.
 */
export function samplePairs(candidates: CandidatePair[], n: number): Array<CandidatePair & { id: string }> {
  const seen = new Set<string>();
  const unique = candidates
    .map((c) => ({ ...c, id: pairId(c.claim, c.passage) }))
    .filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)))
    .sort((a, b) => a.id.localeCompare(b.id));
  const notGreen = unique.filter((c) => c.verdict !== "green");
  const green = unique.filter((c) => c.verdict === "green");
  const fromNotGreen = Math.min(notGreen.length, Math.max(Math.ceil(n / 3), n - green.length));
  return [...notGreen.slice(0, fromNotGreen), ...green.slice(0, n - fromNotGreen)].sort((a, b) => a.id.localeCompare(b.id));
}
