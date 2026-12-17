import { cache } from "react";
import { shownHref } from "@/lib/shell/team-features";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import type { Db } from "@/lib/domain/db";
import { departments } from "@/lib/domain/schema";
import { qaStartsItself } from "@/lib/export/final-qa-start";
import { sendChecksAtApproval } from "@/lib/export/send-rules";
import { refList } from "@/lib/export/submission";
import { plural } from "@/lib/format/count";
import { peopleNames } from "@/lib/people/roster";
import type { ByPerson } from "./open-work-kinds";
import { openWork, openWorkHeld, type OpenItem, type OpenWork, type OpenWorkKind, type OpenWorkStop } from "./open-work";
import { assignWritersPlace, finalQaWords, placeOf, whereDone } from "./open-work-places";
import { span } from "./lifecycle";
import type { StageKey } from "./stages";

/**
 * D-481 step 3: open work as people read it. Each open item becomes one line, or one line per person
 * for the kinds a person holds (questions by writer, To confirm by writer, gates by expert), with the
 * line's words, whether it can start now, where it is done, and the group it sits in. Every page that
 * shows open work (the Overview, Today, the header chip, the drawer, the stage bar, the RFP list and
 * Lite's Send page) reads these lines, so they say the same thing with the same words.
 *
 * The lines are the same for every viewer. The only thing a viewer changes is "Waiting on you" for
 * their own lines, and which line is their next step (`nextLine`).
 */

export type OpenWorkGroup = "before_final_qa" | "before_send";

/** Design (18 Nov): the drawer and the Overview group the lines the same way, in this order. */
export const OPEN_WORK_GROUPS: { key: OpenWorkGroup; words: string }[] = [
  { key: "before_final_qa", words: "Usually before final QA" },
  { key: "before_send", words: "Before the send" },
];

export interface OpenLine {
  /** Unique on the RFP: the check, and the person for a kind a person holds. */
  key: string;
  kind: OpenWorkKind;
  check: string;
  stops: readonly OpenWorkStop[];
  group: OpenWorkGroup;
  /** Who it waits on: a person id, or a department as `dept:<id>`; null when nobody is set yet; undefined for a kind no person holds. */
  person: string | null | undefined;
  /** How many things the line is about (questions, answers, gates, rows); 1 for a single check. */
  count: number;
  /** One plain sentence, the same on every page. */
  words: string;
  /**
   * It can start now: a fact on record, never a stage (D-496). It orders the list and sets the words only: it never
   * takes a press away (Connor, 18 Nov: checks are records, not gates).
   */
  can: boolean;
  /** When it usually waits on something first, what that is, in words that never say it is refused. */
  when: string | null;
  /** Where a person does it, and the press's words (Design's link rule, `open-work-places.ts`). */
  place: { href: string; words: string } | null;
}

export interface LineContext {
  rfp_id: string;
  /** Display names by person id (`peopleNames`), and departments by `dept:<id>`. */
  names: Map<string, string>;
  /** The press for Final QA, in the words of its next act (`finalQaWords`). */
  qaWords: string;
  /** Final QA starts by itself (D-528): its line then reads "marked done". */
  qaStartsItself: boolean;
  /** The ids that name the person looking (person id and actor id), for "Waiting on you". Leave out for a page that is the same for everyone. */
  viewer?: ReadonlySet<string>;
  team?: boolean;
}

/** "Neil" from "Neil Barker", or from an actor id such as "neil.barker"; a department (`dept:<id>`) by its whole name. */
export function firstName(id: string, names: Map<string, string>): string {
  if (id.startsWith("dept:")) return names.get(id) ?? "a department";
  const full = names.get(id)?.trim();
  if (full) return full.split(/\s+/)[0];
  const first = id.split(/[.@_\s]/)[0];
  return first ? first[0].toUpperCase() + first.slice(1) : id;
}

const n = (k: number, one: string, many?: string) => `${k} ${plural(k, one, many)}`;
const has = (k: number) => (k === 1 ? "has" : "have");
const is = (k: number) => (k === 1 ? "is" : "are");
const was = (k: number) => (k === 1 ? "was" : "were");

/** D-151 portal checks as a count (Design, 18 Nov): each check's own words are on the page the press opens. */
const checksToConfirm = (stage: string, status: OpenWork["facts"]["draftChecks"]) => `${n(status.open.length, `${stage} check`)} to confirm.`;

/** The words of a line for one person, or for nobody (null), on the kinds a person holds. With the team features hidden, nobody's work is not a call to assign someone. */
function personWords(check: string, person: string | null, k: number, who: string, team: boolean): string {
  if (check === "questions_approved") return person !== null ? `Waiting on ${who}: ${n(k, "question")}.` : team ? `Assign someone: ${n(k, "question")} ${has(k)} no writer.` : `${n(k, "question")} ${is(k)} not approved yet.`;
  if (check === "no_guess_blanks") return person === null ? `${n(k, "answer")} ${has(k)} a blank marked To confirm.` : `Waiting on ${who}: ${n(k, "answer")} ${has(k)} a blank marked To confirm.`;
  return person !== null ? `Waiting on ${who}: ${n(k, "gate")} to decide.` : team ? `Assign someone: ${n(k, "gate")} ${has(k)} no expert.` : `${n(k, "gate")} ${is(k)} not decided yet.`;
}

/** The words of a line for a kind no person holds. */
function checkWords(item: OpenItem, facts: OpenWork["facts"], qaStartsItself: boolean): string {
  const k = item.refs.length;
  switch (item.check) {
    case "questions_approved":
      return "No questions are read yet.";
    case "answers_checked":
      return `${n(k, "approved answer")} ${was(k)} not checked as written.`;
    case "required_artifacts": {
      const f = facts.forms;
      if (f.artifacts.length === 0) return "Nobody has said whether the buyer asks for any files.";
      if (f.missing.length) return `${n(f.missing.length, "buyer file")} ${is(f.missing.length)} not attached.`;
      const old = f.outdated.length + f.staleTeam.length;
      return `${n(old, "attached file")} ${is(old)} out of date.`;
    }
    case "pricing_form":
      return "No pricing form is marked.";
    case "signed_forms":
      return "No signed form is marked.";
    case "compliance_matrix":
      return mandatoryWords(facts.mandatory.matrix.blocking, new Set(facts.gates.ids));
    case "printed_matrix":
      return "The buyer's compliance matrix has rows to finish.";
    case "draft_checks":
      return checksToConfirm("Draft", facts.draftChecks);
    case "review_checks":
      return checksToConfirm("Review", facts.reviewChecks);
    case "addenda_read":
      return "Nobody has said the buyer updates (addenda) were read.";
    case "submit_checks":
      return sendChecksAtApproval() ? "The submission instructions are not read yet." : checksToConfirm("Submit", facts.submit);
    case "final_qa":
      // S-34: a lifecycle reason stays; the questions not done are said on their own line.
      if (facts.qa.state === "not_ready" && facts.qa.past) return facts.qa.reason;
      return qaStartsItself ? "Final QA is not marked done." : "Final QA is not signed off.";
    default:
      return "Something is open.";
  }
}

/**
 * S-34: one line per fact. An undecided gate is said once, on the gates line, so the mandatory line names
 * only the other open requirements.
 */
export function mandatoryWords(blocking: { id: string; ref: string }[], undecidedGates: Set<string>): string {
  const others = blocking.filter((r) => !undecidedGates.has(r.id));
  const requirements = (k: number) => (k === 1 ? "1 mandatory requirement" : `${k} mandatory requirements`);
  if (others.length === blocking.length) return `${requirements(others.length)} still open: ${refList(others.map((r) => r.ref))}.`;
  if (others.length === 0) return "Each mandatory requirement still open is an undecided gate, listed with the gates.";
  return `${requirements(others.length)} still open besides the undecided gates: ${refList(others.map((r) => r.ref))}.`;
}

/** A line's count: what its words name. The mandatory line names the requirements that are not undecided gates (S-34). */
function countOf(item: OpenItem, facts: OpenWork["facts"]): number {
  if (item.check !== "compliance_matrix") return Math.max(1, item.refs.length);
  const gates = new Set(facts.gates.ids);
  return Math.max(1, facts.mandatory.matrix.blocking.filter((r) => !gates.has(r.id)).length);
}

/** The kinds that wait on a draft answer before a person can do them. */
const NEEDS_A_DRAFT = new Set(["compliance_matrix", "printed_matrix", "draft_checks", "review_checks", "addenda_read", "submit_checks"]);

/** People first by who holds the most, nobody first of all (it needs a person before anyone can start). */
const byPeople = (people: ByPerson) => [...people].filter(([, k]) => k > 0).sort(([a, x], [b, y]) => (a === null ? -1 : b === null ? 1 : y - x));

export function openLines(work: OpenWork, ctx: LineContext): OpenLine[] {
  const { facts } = work;
  const drafted = facts.questions.drafted > 0;
  const lines: OpenLine[] = [];
  for (const item of work.items) {
    const group: OpenWorkGroup = item.stops.includes("final_qa_start") ? "before_final_qa" : "before_send";
    const base = { kind: item.kind, check: item.check, stops: item.stops, group };
    const place = placeOf(ctx.rfp_id, item.check, item.check === "final_qa" ? ctx.qaWords : undefined);
    const people = item.people ? byPeople(item.people) : [];
    if (people.length) {
      for (const [person, k] of people) {
        const mine = person !== null && !!ctx.viewer?.has(person);
        const who = mine ? "you" : person === null ? "" : firstName(person, ctx.names);
        const team = ctx.team ?? true;
        const words = personWords(item.check, person, k, who, team);
        const here = item.check === "questions_approved" && person === null && team ? assignWritersPlace(ctx.rfp_id) : place;
        lines.push({ ...base, key: `${item.check}:${person ?? "nobody"}`, person, count: k, words, can: true, when: null, place: here });
      }
      continue;
    }
    let can = true;
    let when: string | null = null;
    if (item.check === "questions_approved") [can, when] = [false, "Usually done once the RFP has questions."];
    else if (NEEDS_A_DRAFT.has(item.check) && !drafted) [can, when] = [false, "Usually done once a draft answer exists."];
    // Final QA's own state says whether it can start (it counts the questions not done).
    // A sign-off can go on the record at any time (D-545), so an RFP that went past final QA can start it now.
    else if (item.check === "final_qa" && facts.qa.state === "not_ready" && !facts.qa.past) [can, when] = [false, "Usually done after every question is approved."];
    // Every line keeps its place: a line that usually waits is still a record a person can make now (D-545).
    lines.push({ ...base, key: item.check, person: undefined, count: countOf(item, facts), words: checkWords(item, facts, ctx.qaStartsItself), can, when, place });
  }
  // Grouped as Design drew it, keeping the order the work happens inside each group.
  const rank = new Map(OPEN_WORK_GROUPS.map((g, i) => [g.key, i]));
  return lines.map((l, i) => [l, i] as const).sort(([a, i], [b, j]) => rank.get(a.group)! - rank.get(b.group)! || i - j).map(([l]) => l);
}

/** A line's second sentence on the Overview's lead and on Today: when it is usually done, never that a step refuses (Connor, 18 Nov). */
export function lineSub(line: Pick<OpenLine, "group">): string {
  if (line.group !== "before_final_qa") return "Usually done before the send.";
  return teamFeaturesOn() ? "Usually done before final QA starts." : "Usually done before the draft is done.";
}

/** The lines that stop a step. */
export const linesStopping = (lines: readonly OpenLine[], step: OpenWorkStop) => lines.filter((l) => l.stops.includes(step));

/**
 * The next step (decision 4): the first line that can start now, in the order the work happens. For a
 * viewer, the first such line that is theirs, else the first one.
 */
export function nextLine(lines: readonly OpenLine[], viewer?: ReadonlySet<string>): OpenLine | null {
  const ready = lines.filter((l) => l.can);
  return (viewer ? ready.find((l) => typeof l.person === "string" && viewer.has(l.person)) : undefined) ?? ready[0] ?? null;
}

/** The lead's words when nothing is open before the send. */
export const NOTHING_OPEN = "Nothing is open before the send.";

/**
 * What leads where open work is the list (the Overview's lead, and Ask's next step): the next line that can start, the
 * viewer's own first; while none can start, the first line, with no press; or nothing open before the send.
 */
export type OpenLead = { line: OpenLine; yours: boolean; press: boolean } | { line: null };
export function openLead(lines: readonly OpenLine[], next: OpenLine | null, viewer?: ReadonlySet<string>): OpenLead {
  if (next) return { line: next, yours: !!viewer && typeof next.person === "string" && viewer.has(next.person), press: true };
  return lines[0] ? { line: lines[0], yours: false, press: false } : { line: null };
}

/** How many lines are done on each stage, for the stage bar. */
export function linesByView(lines: readonly OpenLine[]) {
  const stages: Partial<Record<StageKey, number>> = {};
  for (const l of lines) {
    const stage = whereDone(l.check, l.person);
    if (stage) stages[stage] = (stages[stage] ?? 0) + 1;
  }
  return { stages };
}

/**
 * Where open work is the list a page shows: from drafting to the send. Before drafting, the work is
 * triage, the decision and the plan (Today's acts); after the send, nothing is open. A page choice, never
 * whether a line can start (that is a fact, D-496).
 */
const OPEN_WORK_STATES: ReadonlySet<string> = new Set(span("drafting", "submission_ready"));
export const listsOpenWork = (lifecycle_state: string | null | undefined) => !!lifecycle_state && OPEN_WORK_STATES.has(lifecycle_state);

/** The lines grouped for a list, empty groups left out. */
export function groupedLines(lines: readonly OpenLine[]) {
  const words = (g: (typeof OPEN_WORK_GROUPS)[number]) => (g.key === "before_final_qa" && !teamFeaturesOn() ? "Before the draft is done" : g.words);
  return OPEN_WORK_GROUPS.map((g) => ({ ...g, words: words(g), lines: lines.filter((l) => l.group === g.key) })).filter((g) => g.lines.length > 0);
}

/** People by person id and departments by `dept:<id>`, the names a line uses. */
export const lineNames = cache((db: Db): Map<string, string> => {
  const names = peopleNames(db);
  for (const d of db.select({ id: departments.department_id, name: departments.name }).from(departments).all()) names.set(`dept:${d.id}`, d.name);
  return names;
});

/**
 * Open work for many RFPs at once, as every list page reads it (the RFP list, Today). The names and the
 * Final QA switch are read once for all of them, and each RFP's lines come from the same `openLines`
 * the one-RFP read uses, so a list and an RFP's own pages cannot disagree. With `held`, the side menu's
 * read, each RFP's open work may be up to a minute old (`openWorkHeld`).
 */
export function openWorkMany(db: Db, rfp_ids: readonly string[], opts: { viewer?: ReadonlySet<string>; now?: Date; held?: boolean } = {}) {
  const now = opts.now ?? new Date();
  const names = lineNames(db);
  const startsItself = qaStartsItself();
  const teamOn = teamFeaturesOn();
  const out = new Map<string, { work: OpenWork; lines: OpenLine[]; next: OpenLine | null }>();
  for (const rfp_id of new Set(rfp_ids)) {
    const work = (opts.held ? openWorkHeld : openWork)(db, rfp_id, now);
    const lines = openLines(work, { rfp_id, names, qaWords: finalQaWords(work.facts.qa.state, startsItself), qaStartsItself: startsItself, viewer: opts.viewer, team: teamOn }).filter((l) => !l.place || shownHref(l.place.href, teamOn) !== null);
    out.set(rfp_id, { work, lines, next: nextLine(lines, opts.viewer) });
  }
  return out;
}

/** One RFP's open work as people read it: the items, the lines and the next step. */
export function rfpOpenWork(db: Db, rfp_id: string, opts: { viewer?: ReadonlySet<string>; now?: Date } = {}) {
  return openWorkMany(db, [rfp_id], opts).get(rfp_id)!;
}
export type RfpOpenWork = ReturnType<typeof rfpOpenWork>;
