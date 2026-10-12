import type { Cite, GoNoGoFact, GoNoGoLine, GoNoGoSummary } from "@/lib/decide/go-no-go";
import { outside, type Outside, type UntrustedSource } from "@/lib/ask/untrusted";
import type { TeamNote } from "@/lib/decide/team-notes";

/**
 * Which words in a go/no-go summary came from outside TSI, marked once at the edge. A summary holds
 * the buyer's words (the package's lines read the RFP's files and can quote them; field values,
 * file names and the RFP's name and buyer come from the documents) and the CRM's (a value whose
 * `from` is the CRM). Everything else is the app's own: kinds, labels, levels, counts, ids, dates
 * and the decider's rationale and conditions, typed by a person at TSI.
 *
 * `markSummary` walks the summary once with a marker. Ask's view marks with `outside()` so a turn
 * reads them labelled; the /r page and the Word file take the cleaned text, so a line planted in a
 * buyer's file never reaches a reader as an instruction.
 */

export const CRM_FROM = "The CRM";

type Mark<T> = (source: UntrustedSource, text: string) => T;

export type Marked<T> = Omit<GoNoGoSummary, "rfp" | "team" | "glance" | "fit" | "value" | "risks" | "effort" | "open"> & {
  rfp: Omit<GoNoGoSummary["rfp"], "name" | "buyer"> & { name: T; buyer: T };
  team?: Array<Omit<TeamNote, "text"> & { text: T }>;
  glance: MarkedFact<T>[];
  fit: Omit<GoNoGoSummary["fit"], "lines"> & { lines: MarkedLine<T>[] };
  value: MarkedFact<T>[];
  risks: Omit<GoNoGoSummary["risks"], "lines"> & { lines: MarkedLine<T>[] };
  effort: Omit<GoNoGoSummary["effort"], "lines"> & { lines: MarkedLine<T>[] };
  open: Omit<GoNoGoSummary["open"], "missing" | "assumptions"> & { missing: T[]; assumptions: T[] };
};
export type MarkedCite<T> = Omit<Cite, "label" | "file"> & { label: T; file: T | null };
export type MarkedLine<T> = Omit<GoNoGoLine, "text" | "cites"> & { text: T; cites: MarkedCite<T>[] };
export type MarkedFact<T> = Omit<GoNoGoFact, "value" | "cites"> & { value: T; cites: MarkedCite<T>[] };

/**
 * A note from the team is a person's words at TSI, but people paste emails into these boxes, so it is
 * marked as Activity marks the same words (D-194): a convert note as the intake email's, a routed
 * answer as words through a review link, a note on Decision like any other reason on the record.
 */
export const noteSource = (n: Pick<TeamNote, "source">): UntrustedSource => (n.source === "intake" ? "intake_email" : n.source === "routed" ? "expert_reply" : "buyer_file");

export function markSummary<T>(s: GoNoGoSummary, mark: Mark<T>): Marked<T> {
  const buyer = (t: string) => mark("buyer_file", t);
  const cite = (c: Cite): MarkedCite<T> => ({ ...c, label: buyer(c.label), file: c.file === null ? null : buyer(c.file) });
  const line = (l: GoNoGoLine): MarkedLine<T> => ({ ...l, text: buyer(l.text), cites: l.cites.map(cite) });
  const fact = (f: GoNoGoFact): MarkedFact<T> => ({ ...f, value: mark(f.from === CRM_FROM ? "crm_note" : "buyer_file", f.value), cites: f.cites.map(cite) });
  const { team, ...rest } = s;
  return {
    ...rest,
    rfp: { ...s.rfp, name: buyer(s.rfp.name), buyer: buyer(s.rfp.buyer) },
    ...(team ? { team: team.map((n) => ({ ...n, text: mark(noteSource(n), n.text) })) } : {}),
    glance: s.glance.map(fact),
    fit: { ...s.fit, lines: s.fit.lines.map(line) },
    value: s.value.map(fact),
    risks: { ...s.risks, lines: s.risks.lines.map(line) },
    effort: { ...s.effort, lines: s.effort.lines.map(line) },
    open: { ...s.open, missing: s.open.missing.map(buyer), assumptions: s.open.assumptions.map(buyer) },
  };
}

/** For Ask: every outside word comes back marked with where it came from. */
export const outsideIn = (s: GoNoGoSummary): Marked<Outside | null> => markSummary(s, (source, text) => outside(source, text));

/** For a reader outside the app and the Word file: the same summary with planted lines taken out. */
export const cleanedIn = (s: GoNoGoSummary): GoNoGoSummary => markSummary(s, (source, text) => outside(source, text)?.text ?? "") as unknown as GoNoGoSummary;
