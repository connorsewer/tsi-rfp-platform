import { label } from "@/lib/rfp/labels";
import { listedGate } from "./gateable";
import type { GateView, RequirementView } from "./requirements-view";

/**
 * D-395. The five groups experts are asked in (Nikki, 11-05), and the pure checks the gate export uses. Safe in the browser.
 * D-408: each group is a department on People, found by its stable key, so a group shows the department's name as People
 * shows it (`departmentWords`). These words are the seeded names, used where no department is passed in.
 */

export const EXPERT_GROUPS = ["finance", "compliance", "hr", "it", "other"] as const;
export type ExpertGroup = (typeof EXPERT_GROUPS)[number];
export const GROUP_WORDS: Record<ExpertGroup, string> = { finance: "Finance", compliance: "Compliance and legal", hr: "HR", it: "IT", other: "Other" };
export type GroupWords = Record<ExpertGroup, string>;
/** What `expertGroup` sends each group, in words People shows beside the department. Fixed in code with the matching below. */
export const GROUP_TOPICS: Record<ExpertGroup, string> = {
  finance: "finance, pricing, payment, invoices and fees",
  compliance: "compliance, legal terms, licenses, certifications, contracts and eligibility",
  hr: "staffing and personnel",
  it: "security, privacy, data and technology",
  other: "insurance, bonds and anything else",
};

/**
 * The group a row's category suggests. D-578: the row's category, never the gate's: a gate Signet suggested and a gate a
 * person made on the same row go to the same group. Categories can be free text ("insurance_cgl_and_umbrella",
 * "contractual term, renewal, and termination"), so this matches words, not values. "Other" and "General" go to
 * Other, and so do insurance and bonds, and any category no rule below names.
 */
export function expertGroup(category: string | null | undefined): ExpertGroup {
  const w = (category ?? "").toLowerCase();
  if (!w || w === "other" || w === "general") return "other";
  if (/financ|pric|payment|invoice|\bfee/.test(w)) return "finance";
  if (/staff|\bhr\b|human resource|personnel/.test(w)) return "hr";
  if (/secur|privacy|data|cyber|\bit\b|technolog/.test(w)) return "it";
  if (/complian|legal|licens|certif|contract|eligib|geograph|submission/.test(w)) return "compliance";
  return "other";
}

const isGroup = (k: string | null | undefined): k is ExpertGroup => !!k && (EXPERT_GROUPS as readonly string[]).includes(k);

/**
 * D-584: Signet's suggested group for a gate nobody chose a group for, and the only reader of the row's category for
 * routing (guard test). The department a person chose as the row's Expert (by its stable key), else the group the
 * row's category suggests. A chosen person keeps the category's group.
 */
export function suggestedGroup(row: Pick<RequirementView, "category" | "expert">, keyOf?: (department_id: string) => string | null | undefined): ExpertGroup {
  const e = row.expert;
  if (e?.kind === "department") {
    const key = keyOf?.(e.id);
    if (isGroup(key)) return key;
  }
  return expertGroup(row.category);
}

/**
 * D-584, a gate's group key for the export's filter: the group a person chose, else Signet's suggestion. A chosen
 * department with no group key counts as Other in the filter until the filter lists every department on People.
 */
export function gateGroup(row: Pick<RequirementView, "category" | "expert"> & { gate?: Pick<GateView, "group"> | null }, keyOf?: (department_id: string) => string | null | undefined): ExpertGroup {
  const chosen = row.gate?.group;
  if (chosen) return isGroup(chosen.key) ? chosen.key : "other";
  return suggestedGroup(row, keyOf);
}

/** D-584: a gate's group in words, as the Gate column, the panel and the export say it. */
export function gateGroupWords(row: Pick<RequirementView, "category" | "expert"> & { gate?: Pick<GateView, "group"> | null }, words: GroupWords, keyOf?: (department_id: string) => string | null | undefined): { name: string; state: "chosen" | "archived" | "suggested" } {
  const chosen = row.gate?.group;
  if (chosen) return { name: chosen.name, state: chosen.archived ? "archived" : "chosen" };
  return { name: words[suggestedGroup(row, keyOf)], state: "suggested" };
}

/** "IT", "IT (suggested)", "Legal review (archived)": the export's Group cell. */
export const groupCell = (g: { name: string; state: "chosen" | "archived" | "suggested" }) => (g.state === "chosen" ? g.name : `${g.name} (${g.state})`);

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Two gates have the same words only when the words match exactly once case, spaces, quotes and other marks are
 * set aside. Numbers always count, so "three years" and "five years" never pair. Near matches do not pair: a person
 * reads those one at a time (adversarial review, 11-05).
 */
export function sameWords(a: string, b: string): boolean {
  const wa = words(a);
  return wa.length > 0 && wa === words(b);
}

export interface ExportGate {
  id: string;
  /** The RFP's own reference ("8.2", "B.4"); null when the RFP gave the row none. */
  reference: string | null;
  /** Signet's row ("Row 12"), so the person who sends the file can find each gate again. */
  label: string;
  group: ExpertGroup;
  /** D-584: the Group cell: the group a person chose, else Signet's suggestion, marked so. */
  group_words: string;
  /** D-578: the row's category in words ("Other", "Security"), as a person chose it on the row or in Mark as. */
  category: string;
  open: boolean;
  section: string | null;
  /** "Attachment B - Standard Terms and Conditions.pdf · page 2": the gate's first source, else the row's. */
  source: string | null;
  file: string | null;
  text: string;
  /** The other gates in this list with exactly the same words, by reference (else row). */
  same: string[];
  /** D-402: a one-choice gate's choices, in the RFP's words and document order; empty for any other gate. */
  choices: string[];
  /**
   * The person assigned to the gate's row, as the Gates page shows it ("Confirms: Name"); null when nobody is.
   * Only a person a writer picked: Signet's suggested expert never goes in the file (Nikki, 11-08).
   */
  assigned: string | null;
}

/** Every gate the Gates view lists, in the view's order, with what the export needs. */
export function gatesOf(rows: readonly RequirementView[], keyOf?: (department_id: string) => string | null | undefined, words: GroupWords = GROUP_WORDS): ExportGate[] {
  const out: ExportGate[] = [];
  for (const r of rows) {
    if (r.kind === "heading" || !r.gate || !listedGate(r.gate.disposition)) continue;
    // D-578: the full heading path over the gate, as the expert reads it above the gate.
    const section = r.gate.under;
    out.push({
      id: r.id,
      reference: r.source_label ? r.label : null,
      label: `Row ${r.label.replace(/^#/, "")}`,
      group: gateGroup(r, keyOf),
      group_words: groupCell(gateGroupWords(r, words, keyOf)),
      category: label(r.category),
      open: r.gate.disposition === "unresolved",
      section,
      source: (r.gate.citations[0] ?? r.citations[0])?.label || null,
      file: r.file,
      text: r.text,
      same: [],
      choices: (r.gate.choices ?? []).map((c) => `${c.name ? `${c.name} ` : ""}${c.text.trim()}`),
      // D-509: the expert a person chose for the row; Signet's suggestion is never named as assigned.
      assigned: r.expert && !r.expert.suggested && r.expert.kind !== "none" ? (r.expert.kind === "department" ? `${r.expert.name} department` : r.expert.name) : null,
    });
  }
  const name = (g: ExportGate) => [g.reference ?? g.label, fileWords(g.source)].filter(Boolean).join(", ");
  for (let i = 0; i < out.length; i++)
    for (let j = i + 1; j < out.length; j++)
      if (sameWords(out[i].text, out[j].text)) {
        out[i].same.push(name(out[j]));
        out[j].same.push(name(out[i]));
      }
  return out;
}

/** "Attachment B - Standard Terms.pdf · page 2" → "Attachment B - Standard Terms.pdf". */
const fileWords = (source: string | null) => (source ? source.split(" · ")[0] : null);

/** Buyer words are untrusted: a cell that starts = + - @ would run as a formula in Excel, so it gets a leading quote. */
export const cellSafe = (text: string) => (/^[=+\-@\t\r]/.test(text) ? `'${text}` : text);

export interface ExportChoice {
  group: ExpertGroup | null;
  /** Open gates only (the default) or every gate the Gates view lists. */
  open: boolean;
  /** The Gates view's File filter: a package item id, or null for every file. */
  file: string | null;
  /** D-409: one send to a department: exactly the gates in it, named for that department; group, open and file are ignored. */
  send?: { send_id: string; department_id: string } | null;
}

export function pickGates(gates: ExportGate[], choice: ExportChoice): ExportGate[] {
  return gates.filter((g) => (!choice.group || g.group === choice.group) && (!choice.open || g.open) && (!choice.file || g.file === choice.file));
}

/** The counts the dialog shows: per group, for the open-or-every choice and the file filter. */
export function groupCounts(gates: ExportGate[], choice: Omit<ExportChoice, "group">): Record<ExpertGroup | "all", number> {
  const base = pickGates(gates, { ...choice, group: null });
  const counts = { all: base.length } as Record<ExpertGroup | "all", number>;
  for (const g of EXPERT_GROUPS) counts[g] = base.filter((x) => x.group === g).length;
  return counts;
}


/** "IT 12, Finance 3, Other 8": how many of each group, most first, then by name. */
export function groupTally(names: readonly string[]): string {
  const n = new Map<string, number>();
  for (const x of names) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, v]) => `${k} ${v}`).join(", ");
}

/**
 * D-584 (Design): the one toast form for Make a gate. "Made 1 gate on 2.5.1, group Finance." or "Made 23 gates: IT 12,
 * Finance 3, Other 8." and, when some picked rows were gates already, "The other 4 were gates already."
 */
export function madeGatesWords(made: ReadonlyArray<{ name: string; group: string | null }>, already = 0): string {
  const groups = made.map((m) => m.group ?? "no group");
  const one = made.length === 1 ? made[0]! : null;
  const head = one ? `Made 1 gate on ${one.name}${one.group ? `, group ${one.group}` : ""}.` : new Set(groups).size === 1 ? `Made ${made.length} gates, group ${groups[0]}.` : `Made ${made.length} gates: ${groupTally(groups)}.`;
  const rest = already ? ` The other ${already} ${already === 1 ? "was a gate" : "were gates"} already.` : "";
  return `${head}${rest}`;
}

/** Each group's name as People shows it now, from the departments the page has; the seeded name where none has the key. */
export function groupWordsFrom(departments: ReadonlyArray<{ key?: string | null; name: string }>): GroupWords {
  return Object.fromEntries(EXPERT_GROUPS.map((k) => [k, departments.find((d) => d.key === k)?.name ?? GROUP_WORDS[k]])) as GroupWords;
}
