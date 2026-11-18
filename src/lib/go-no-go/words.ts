import type { Cite, GoNoGoFact, GoNoGoLine, GoNoGoSummary } from "@/lib/decide/go-no-go";
import { monthDay, monthDayYear } from "@/lib/format/date";
import { usdCompact } from "@/lib/format/money";
import { formatDateTime, isPast } from "@/lib/rfp/dates";
import { stateOfDays } from "@/lib/rfp/deadline-state";
import { label } from "@/lib/rfp/labels";
import { COMPANY, isEntity } from "@/lib/rfp/entity";
import { RFX_TYPE_CRM, type RfxType } from "@/lib/domain/enums";
import { NOTE_SOURCE_WORDS, type TeamNote } from "@/lib/decide/team-notes";

/**
 * A frozen summary in words, once, so the page, the link, the Word file and the CRM note say the
 * same thing. Names come in already resolved (`name`), and dates read in the zone passed. Plain
 * strings only: how a citation is drawn (a link in the app, plain text on a link or in print) is
 * the caller's.
 */

export interface Row {
  label: string;
  value: string;
  /** "Confirmed by a person", "From the CRM": where a value with no page came from. */
  note: string | null;
  cites: Cite[];
}

export interface Part {
  id: "fit" | "value" | "risks" | "effort" | "open";
  title: string;
  /** One line under the title: the level, counts. */
  lead: string | null;
  rows: Row[];
  lines: GoNoGoLine[];
  /** Plain items with no source of their own (open questions). */
  items: string[];
  /** Said when the part has nothing to show. */
  empty: string;
}

export interface SummaryWords {
  eyebrow: string;
  title: string;
  about: string;
  /** The recommendation or decision, one sentence. */
  headline: string;
  /** Who and when, or what it waits on. */
  sub: string | null;
  conditions: string[];
  /** The decider's own words, quoted. */
  rationale: string | null;
  /** D-194: the team's notes, each in the person's words with who, where and when. */
  team: TeamNoteWords[];
  glance: Row[];
  parts: Part[];
  footer: string[];
  /** The package's analysis may be behind the records. */
  stale: string | null;
}

type Name = (actor_id: string) => string;

/** One note from the team as a reader sees it: the words, then "Barb Lucas · Answer to a routed link · Oct 11". */
export interface TeamNoteWords {
  text: string;
  who: string;
}

/** The one shape Decision and the summary draw a note in. */
export function teamNoteWords(n: Pick<TeamNote, "text" | "by" | "source" | "at" | "via_ask">, name: Name, zone: string): TeamNoteWords {
  return { text: n.text, who: [`${name(n.by)}${n.via_ask ? " via Ask" : ""}`, NOTE_SOURCE_WORDS[n.source], monthDay(n.at, zone)].join(" · ") };
}

const lower = (v: string) => label(v).toLowerCase();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const money = (key: string) => key === "annual_value" || key === "total_value" || key === "tcv";

/** "RFP, page 14" style: the file, then the place in it. */
export function citeText(c: Cite): string {
  return c.file ? `${c.file}, ${c.label}` : c.label;
}

function factRow(f: GoNoGoFact): Row {
  const value = money(f.key) && Number.isFinite(Number(f.value)) ? usdCompact(Number(f.value)) : f.key === "strategic_value" ? label(f.value) : f.value;
  const note = f.from ?? (f.confirmed && !f.cites.length ? "Confirmed by a person" : null);
  return { label: f.label, value, note, cites: f.cites };
}

/** D-202. The company that bids, when it isn't TSI: "DebtNext", named once, in the line under the title. */
const bidderName = (s: GoNoGoSummary): string | null => (s.rfp.entity && isEntity(s.rfp.entity) && s.rfp.entity !== "TSI" ? COMPANY[s.rfp.entity] : null);

function headlineOf(s: GoNoGoSummary, name: Name, zone: string): Pick<SummaryWords, "headline" | "sub" | "conditions" | "rationale"> {
  const h = s.headline;
  if (h.state === "decided") {
    const went = h.suggested ? ` The system suggested ${lower(h.suggested)}.` : "";
    return {
      headline: `${label(h.decision)}.`,
      sub: `Decided by ${name(h.decided_by)} on ${monthDayYear(h.decided_at, zone)}.${went}`,
      conditions: h.conditions,
      rationale: h.rationale.trim() || null,
    };
  }
  if (h.state === "suggested") {
    const due = h.due_at ? ` Decision due ${monthDay(h.due_at, zone)}` : "";
    const owner = h.owner_id ? `${due ? "" : " Decision"} from ${name(h.owner_id)}` : "";
    return {
      headline: `The system suggests ${lower(h.suggested)}.`,
      sub: `${label(h.confidence)} confidence. Not decided yet.${due}${owner}${due || owner ? "." : ""}`,
      conditions: [],
      rationale: null,
    };
  }
  return { headline: "No recommendation yet.", sub: "There is no decision package and no decision on record.", conditions: [], rationale: null };
}

/** A line or value that is empty once planted lines are taken out (`cleanedIn`) says nothing, so it isn't shown. */
const said = (t: string) => t.trim().length > 0;
const keep = (lines: GoNoGoLine[]) => lines.filter((l) => said(l.text));

/**
 * The count the version froze, in the header's words: "Due today" until the moment passed at `read_at`, then late. The moment
 * is read on the deadline's own clock (TSI's when the RFP names none); versions made before 11-14 carry no zone, so the viewer's.
 */
function deadlineNote(effort: GoNoGoSummary["effort"], readAt: string, viewerZone: string): string | null {
  if (effort.days_left == null || !effort.deadline) return null;
  const zone = "timezone" in effort ? effort.timezone : viewerZone;
  return stateOfDays(effort.days_left, isPast(effort.deadline, new Date(readAt), zone)).words;
}

export function summaryWords(s: GoNoGoSummary, made: { at: string; by: string }, name: Name, zone: string): SummaryWords {
  const rfx = s.rfp.rfx_type ? (RFX_TYPE_CRM[s.rfp.rfx_type as RfxType] ?? label(s.rfp.rfx_type)) : null;
  const deadline = s.effort.deadline
    ? { label: "Responses due", value: formatDateTime(s.effort.deadline, zone), note: deadlineNote(s.effort, s.read_at, zone), cites: [] }
    : null;
  const analysed = !!s.package;
  const notAnalysed = "Not analysed: decided without a decision package.";

  const fitLead = [s.fit.level ? `${label(s.fit.level)} attractiveness` : null, s.fit.library ? `the library has approved answers for ${s.fit.library.approved} of ${s.fit.library.total} questions` : null]
    .filter(Boolean)
    .join("; ");
  const past = s.fit.past;
  const fitRows: Row[] = past
    ? [
        { label: "Past bids with this buyer", value: `${past.issuer.won} won, ${past.issuer.lost} lost`, note: past.since ? `Decided since ${past.since}` : null, cites: [] },
        { label: "Past bids in this line of business", value: `${past.line.won} won, ${past.line.lost} lost`, note: null, cites: [] },
      ]
    : [];

  const gates = s.risks.gates.total ? `${plural(s.risks.gates.total, "gate")}, ${s.risks.gates.open} open` : null;
  const effortRows: Row[] = [
    { label: "Questions to answer", value: String(s.effort.questions), note: s.effort.mandatory ? `${s.effort.mandatory} mandatory requirements` : null, cites: [] },
    ...(s.effort.tier ? [{ label: "Support tier", value: label(s.effort.tier.value), note: s.effort.tier.assigned ? "Assigned" : "Suggested", cites: [] }] : []),
  ];
  const openItems = [
    ...s.open.missing.filter(said),
    ...s.open.fields,
    ...s.open.assumptions.filter(said).map((a) => `Assumed: ${a}`),
    ...(s.open.buyer_questions_waiting ? [`${plural(s.open.buyer_questions_waiting, "question")} to the buyer waiting on an answer`] : []),
  ];

  const parts: Part[] = [
    { id: "fit", title: "Fit", lead: fitLead || null, rows: fitRows, lines: keep(s.fit.lines), items: [], empty: analysed ? "The package names no cited fit factors." : notAnalysed },
    { id: "value", title: "Value", lead: null, rows: s.value.filter((f) => said(f.value)).map(factRow), lines: [], items: [], empty: "No value is on record yet." },
    {
      id: "risks",
      title: "Risks and gates",
      lead: [s.risks.level ? `${label(s.risks.level)} risk` : null, gates].filter(Boolean).join("; ") || null,
      rows: [],
      lines: keep(s.risks.lines),
      items: [],
      empty: analysed ? "The package names no cited risks." : notAnalysed,
    },
    { id: "effort", title: "Effort", lead: s.effort.level ? `Feasibility: ${lower(s.effort.level)}` : null, rows: effortRows, lines: keep(s.effort.lines), items: [], empty: "" },
    { id: "open", title: "Open questions", lead: null, rows: [], lines: [], items: openItems, empty: "Nothing is open." },
  ];

  const footer = [
    s.package ? `Made from decision package version ${s.package.version} of ${monthDayYear(s.package.generated_at, zone)}.` : "Made from the decision on record. No decision package was made.",
    `Made by ${name(made.by)} on ${monthDayYear(made.at, zone)}.`,
    "Prepared from the RFP's own documents and TSI's records. Not a decision.",
    ...(s.rfp.practice ? ["This is a practice RFP."] : []),
  ];

  return {
    eyebrow: "Go/no-go summary",
    title: s.rfp.name,
    about: [s.rfp.buyer, bidderName(s) ? `${bidderName(s)} bid` : null, bidderName(s) === label(s.rfp.line_of_business) ? null : label(s.rfp.line_of_business), rfx].filter(Boolean).join(" · "),
    ...headlineOf(s, name, zone),
    team: (s.team ?? []).filter((n) => said(n.text)).map((n) => teamNoteWords(n, name, zone)),
    glance: [...(deadline ? [deadline] : []), ...s.glance.filter((f) => said(f.value)).map(factRow)],
    parts,
    footer,
    stale: s.package?.stale ? "The RFP's records changed since this package was made. Run the package again for fresh analysis." : null,
  };
}
