import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { kickoffAnswers } from "@/lib/decide/kickoff";
import { latestWinThemes } from "@/lib/decide/win-themes";
import { lobLabel } from "@/lib/library/labels";
import { formatDeadlineTime } from "@/lib/rfp/dates";
import { actorName } from "@/lib/shell/people";

/**
 * Writer view W1: the brief. What a writer needs before writing a word, without opening
 * Triage or Plan: who the buyer is, who TSI bids as, when it is due, who owns the bid, the
 * notes every answer follows (drafting notes) and the win themes. The themes are the kick-off
 * answer a person saved, else the ones the plan drafted, marked as a draft.
 */
export interface WriterBrief {
  buyer: string;
  bid_as: string | null;
  due: string;
  owner: string | null;
  notes: string | null;
  themes: string[];
  themes_from: "kickoff" | "drafted" | null;
  /** Where each part is edited: drafting notes on Answers, themes in the plan's kick-off. */
  notes_href: string;
  themes_href: string;
}

const KICKOFF_THEMES = "themes";

/** A saved answer as lines: one theme per line, list marks dropped. */
export const themeLines = (answer: string) =>
  answer
    .split(/\n+/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter(Boolean);

/** The bid owner is a person row: their name comes from People, never the bare id. */
const ownerName = (db: Db, person_id: string) =>
  db.select({ name: people.name }).from(people).where(eq(people.person_id, person_id)).get()?.name ?? actorName(person_id);

export function writerBrief(db: Db, rfp_id: string): WriterBrief | null {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const saved = kickoffAnswers(db, rfp_id)?.items.find((i) => i.id === KICKOFF_THEMES && i.answer.trim());
  const drafted = saved ? [] : (latestWinThemes(db, rfp_id)?.themes ?? []).map((t) => t.theme);
  const themes = saved ? themeLines(saved.answer) : drafted;
  return {
    buyer: rfp.issuer_name,
    bid_as: rfp.line_of_business === "OTHER" ? null : lobLabel(rfp.line_of_business),
    due: formatDeadlineTime(rfp.submission_deadline, rfp.submission_timezone),
    owner: rfp.opportunity_owner_id ? ownerName(db, rfp.opportunity_owner_id) : null,
    notes: rfp.drafting_notes?.trim() || null,
    themes,
    themes_from: themes.length ? (saved ? "kickoff" : "drafted") : null,
    notes_href: `/rfps/${rfp_id}/drafting?notes=open`,
    themes_href: `/rfps/${rfp_id}/plan`,
  };
}
