import { isActionRefusal, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { pickerRoster } from "@/lib/people/directory";
import { matchesQuery } from "@/lib/shell/palette-entries";
import { outlineSections } from "@/lib/write/sections";
import type { Outside } from "./untrusted";
import type { ViewRead } from "./views";

/**
 * R3: Ask turns a name into the id an act takes, for the kinds the app's search box doesn't list:
 * people, an RFP's plan tasks and milestones, and its Document's sections. A resolver, not a search
 * engine: each group is capped, and a row is its id, its label, one line of detail and the page it
 * opens on, never body text.
 *
 * People come from the roster S2d-3's mentions resolve against (`pickerRoster`), so finding and
 * mentioning agree on who exists. Everything on an RFP is read through Ask's own view of the page,
 * as the person (`readView`, with the turn's memo), and filtered: a row that page wouldn't show them
 * isn't found, and a label the page marks as outside text stays marked. A found id gives no right
 * to act: each act checks the person and the record itself, and only a person picked with "@" is
 * ever the expert a question goes to (S2d-3).
 */

/** The most rows one group returns. */
export const FIND_MAX = 10;

export interface Found {
  id: string;
  label: string | Outside | null;
  detail: string | null;
  opens: string;
}

const text = (v: string | Outside | null | undefined) => (v == null ? null : typeof v === "string" ? v : v.text);

/** Each word typed starts a word of the name, ignoring case: "ne br" finds Neil Brooks; so does "neil". */
export function nameMatches(name: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return false;
  const parts = name.toLowerCase().split(/[\s()]+/).filter(Boolean);
  return words.every((w) => parts.some((p) => p.startsWith(w)));
}

/** People on People whose name matches, by id and name only. */
export function findPeople(roster: ReadonlyArray<{ person_id: string; name: string }>, query: string): Found[] {
  return roster
    .filter((p) => nameMatches(p.name, query))
    .slice(0, FIND_MAX)
    .map((p) => ({ id: p.person_id, label: p.name, detail: null, opens: "/people" }));
}

/** What Ask's Plan view returns that a finder reads (`views/plan.ts`). */
interface PlanRead {
  tasks?: Array<{ id: string; title: string; owner: string | null; due: string | null; status: string }>;
  milestones?: Array<{ id: string; title: string; planned: string; status: string; owner: string | null }>;
}

/** What Ask's Document view returns, as an outline, that a finder reads (`views/document.ts`). */
interface DocumentRead {
  sections?: Array<{ section: string; title: string | Outside | null }>;
}

export interface OnRfp {
  rfp: { id: string; label: string };
  tasks: Found[];
  milestones: Found[];
  sections: Found[];
}

/** The plan's tasks and milestones whose title (or owner, for a task) matches, as the Plan view returned them. */
export function inPlan(data: unknown, rfp_id: string, query: string): Pick<OnRfp, "tasks" | "milestones"> {
  const plan = (data ?? {}) as PlanRead;
  const opens = `/rfps/${rfp_id}/plan`;
  return {
    tasks: (plan.tasks ?? [])
      .filter((t) => matchesQuery(query, t.title, t.owner))
      .map((t) => ({ id: t.id, label: t.title, detail: [t.owner ?? "No owner", t.status].join(" · "), opens })),
    milestones: (plan.milestones ?? [])
      .filter((m) => matchesQuery(query, m.title, m.owner))
      .map((m) => ({ id: m.id, label: m.title, detail: [m.planned.slice(0, 10), m.status].join(" · "), opens })),
  };
}

/**
 * The Document's sections whose number or heading matches, as the Document view returned them, each
 * with the id the section acts take. The view names a section by its number (or, with none, its
 * heading's row); the id comes from the same outline the acts mark ready (`outlineSections`).
 */
export function inDocument(data: unknown, outline: ReadonlyArray<{ section_id: string; label: string | null }>, rfp_id: string, query: string): Found[] {
  const ids = new Map(outline.map((s) => [s.label ?? s.section_id, s.section_id] as const));
  return ((data ?? {}) as DocumentRead).sections?.flatMap((s) => {
    const id = ids.get(s.section);
    if (!id || !matchesQuery(query, s.section, text(s.title))) return [];
    return [{ id, label: s.title, detail: s.section === id ? null : `Section ${s.section}`, opens: `/rfps/${rfp_id}/drafting/document?section=${encodeURIComponent(s.section)}` }];
  }) ?? [];
}

type Read = (path: string) => Promise<ViewRead | ActionRefusal>;

/**
 * Tasks, milestones and sections on each RFP, read through Ask's views as the person. An RFP whose
 * Plan the person can't read is left out whole; one whose Document they can't read has no sections.
 * Each group is capped across every RFP it reads.
 */
export async function onRfps(db: Db, read: Read, rfps: ReadonlyArray<{ id: string; label: string }>, query: string): Promise<{ tasks: Array<Found & { rfp_id: string }>; milestones: Array<Found & { rfp_id: string }>; sections: Array<Found & { rfp_id: string }> }> {
  const out = { tasks: [] as Array<Found & { rfp_id: string }>, milestones: [] as Array<Found & { rfp_id: string }>, sections: [] as Array<Found & { rfp_id: string }> };
  for (const rfp of rfps) {
    const plan = await read(`/rfps/${rfp.id}/plan`);
    if (isActionRefusal(plan)) continue;
    const found = inPlan(plan.data, rfp.id, query);
    out.tasks.push(...found.tasks.map((f) => ({ ...f, rfp_id: rfp.id })));
    out.milestones.push(...found.milestones.map((f) => ({ ...f, rfp_id: rfp.id })));
    const doc = await read(`/rfps/${rfp.id}/drafting/document`);
    if (!isActionRefusal(doc)) out.sections.push(...inDocument(doc.data, outlineSections(db, rfp.id), rfp.id, query).map((f) => ({ ...f, rfp_id: rfp.id })));
  }
  return { tasks: out.tasks.slice(0, FIND_MAX), milestones: out.milestones.slice(0, FIND_MAX), sections: out.sections.slice(0, FIND_MAX) };
}

/** People on People, from the roster mentions resolve against. */
export const peopleNamed = (db: Db, query: string) => findPeople(pickerRoster(db), query);
