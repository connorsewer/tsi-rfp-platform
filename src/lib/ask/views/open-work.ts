import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { groupedLines, lineNames, lineSub, linesByView, listsOpenWork, NOTHING_OPEN, openLead, rfpOpenWork, type OpenLine } from "@/lib/rfp/open-work-lines";
import type { ViewContext } from "../view";
import { actsViewer } from "./acts";

/** The ids that name the person looking, as the RFP layout passes them to the page: person id and actor id. */
export function viewerIds(principal: ViewContext["principal"]): ReadonlySet<string> {
  const viewer = actsViewer(principal);
  return new Set(typeof viewer === "string" ? [] : viewer.ids);
}

/**
 * D-481 step 4: open work as Ask reads it, the same list the RFP's header chip, drawer, stage bar and Overview show,
 * so Ask says what the page says. From drafting to the send; before drafting the work is Today's acts, and after the
 * send nothing is open (null). The lines are the app's own words: a ref in them is a number, never the buyer's words.
 * Nothing on the list stops a step (D-545): `ready_now` only orders the list, as it does on the page, and every
 * line keeps its press.
 */
export function openWorkBlock(ctx: Pick<ViewContext, "db" | "principal">, rfp_id: string, lifecycle_state: string | null | undefined) {
  if (!listsOpenWork(lifecycle_state)) return null;
  const { db } = ctx;
  const ids = viewerIds(ctx.principal);
  const open = rfpOpenWork(db, rfp_id, { viewer: ids });
  const names = lineNames(db);
  const lead = openLead(open.lines, open.next, ids);
  const who = (l: OpenLine) => (l.person === undefined ? {} : { who: l.person === null ? null : ids.has(l.person) ? "you" : (names.get(l.person) ?? l.person) });
  // `ready_now` only orders the list; a line that is not ready now still has its press (D-545), and `when` says what it usually follows.
  const line = (l: OpenLine) => ({ line: l.words, ...who(l), ready_now: l.can, when: l.when, opens: l.place ? { press: l.place.words, href: l.place.href } : null });
  return {
    open: open.lines.length,
    // The Overview's lead: the next line that is ready now (the viewer's own first), else the first line.
    next: lead.line
      ? { ...line(lead.line), yours: lead.yours, usually: lead.press ? lineSub(lead.line) : null }
      : { line: NOTHING_OPEN, opens: { press: "Go to Export", href: `/rfps/${rfp_id}/export` } },
    groups: groupedLines(open.lines).map((g) => ({ group: g.words, lines: g.lines.map(line) })),
    // The stage bar's counts: how many open lines are done on each stage.
    by_stage: linesByView(open.lines, teamFeaturesOn()).stages,
  };
}
