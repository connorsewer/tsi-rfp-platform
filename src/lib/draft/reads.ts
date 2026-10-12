import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { prompts, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import { kickoffAnswers, kickoffWaiver } from "@/lib/decide/kickoff";
import { kickoffQuestions } from "@/lib/decide/kickoff-questions";
import { latestWinThemes } from "@/lib/decide/win-themes";
import { KICKOFF_NOT_FOR_DRAFTING } from "./bid-context";

/**
 * D-194 3d: what the next drafts will read about the bid, said where the spend happens (beside
 * Confirm tier and plan, and in the Draft all confirm). Counted from the same records bidContext()
 * hands the drafter, with no model call: the kick-off answers that go to drafting, the drafting
 * notes, and the plan's drafted win themes while nobody has saved the themes answer.
 */
export interface DrafterReads {
  /** Kick-off questions on the list now that go to the drafter, and how many have an answer. */
  kickoff: { answered: number; of: number };
  notes: boolean;
  /** Drafted win themes standing in for the themes answer; 0 once a person saved it. */
  themes: number;
  /** The kick-off was waived when the plan was confirmed, so nobody is asked to record it first. */
  waived: boolean;
}

const THEMES = "themes";
/** AI-TASK-009, the drafter. */
const DRAFT_TASK = "AI-TASK-009";

export function drafterReads(db: Db, rfp_id: string): DrafterReads | null {
  const rfp = db.select({ notes: rfp_opportunities.drafting_notes }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const questions = kickoffQuestions(db).filter((q) => !KICKOFF_NOT_FOR_DRAFTING.has(q.id));
  const record = kickoffAnswers(db, rfp_id, questions);
  const answered = record ? record.answers.filter((a) => a.trim()).length : 0;
  const themesSaved = !!record?.items.some((i) => i.id === THEMES && i.answer.trim());
  return {
    kickoff: { answered, of: questions.length },
    notes: !!rfp.notes?.trim(),
    themes: themesSaved ? 0 : (latestWinThemes(db, rfp_id)?.themes.length ?? 0),
    waived: kickoffWaiver(db, rfp_id) !== null,
  };
}

const list = (parts: string[]) => (parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

/**
 * Design audit C3. "They'll read 2 of 9 kick-off answers and no drafting notes." with the advice
 * "Record the kick-off first so the drafts read it." while kick-off answers are missing; "They'll
 * read the kick-off, the drafting notes and 3 win themes." when everything is filled. `advice` is
 * split so a page can make "kick-off" a link.
 */
export function drafterReadsWords(r: DrafterReads): { reads: string; advice: { before: string; link: string; after: string } | null } {
  const { answered, of } = r.kickoff;
  const kickoff = of === 0 ? null : answered === of ? "the kick-off" : answered === 0 ? "no kick-off answers" : `${answered} of ${of} kick-off answers`;
  const themes = r.themes ? `${r.themes} win ${r.themes === 1 ? "theme" : "themes"}` : null;
  const notes = r.notes ? "the drafting notes" : "no drafting notes";
  const parts = [kickoff, themes, notes].filter((p): p is string => !!p);
  const reads = `They'll read ${list(parts)}.`;
  return { reads, advice: of > 0 && answered < of && !r.waived ? { before: "Record the ", link: "kick-off", after: " first so the drafts read it." } : null };
}

/** The same sentence as plain words, for Ask's Plan view. */
export function drafterReadsSentence(r: DrafterReads): string {
  const w = drafterReadsWords(r);
  return w.advice ? `${w.reads} ${w.advice.before}${w.advice.link}${w.advice.after}` : w.reads;
}

/** One line of "What this draft read" (design audit C4): a count (0 reads as None) and where its record is. */
export interface DraftReadLine {
  label: string;
  count: number;
  /** Read as Yes or None rather than a count. */
  presence?: true;
  href: string;
}

const MARKER = /<<<UNTRUSTED (\S+) source_type=(\S+) source_id=(\S+)>>>\n([\s\S]*?)\n<<<END UNTRUSTED \1>>>/g;

/**
 * D-194 3d: what one drafting run read about the bid, from the prompt it was sent (the fenced
 * segments name their source). Null for any other run, or when the prompt is no longer kept.
 * Win themes show only when the drafted themes stood in for the kick-off's themes answer.
 */
export function draftRunReads(db: Db, run: { task_id: string; rfp_id: string | null; prompt_hash: string }): DraftReadLine[] | null {
  if (run.task_id !== DRAFT_TASK || !run.rfp_id) return null;
  const user = db.select({ user: prompts.user }).from(prompts).where(eq(prompts.prompt_hash, run.prompt_hash)).get()?.user;
  if (!user) return null;
  const seg = [...user.matchAll(MARKER)].map((m) => ({ type: m[2]!, id: m[3]!, text: m[4]! }));
  const of = (t: string) => seg.filter((s) => s.type === t);
  const themes = of("win_themes")[0];
  const expert = of("expert_reply")[0];
  const requirement = expert ? db.select({ r: sme_questions.requirement_id }).from(sme_questions).where(eq(sme_questions.sme_question_id, expert.id)).get()?.r : undefined;
  const at = (path: string) => `/rfps/${run.rfp_id}${path}`;
  return [
    { label: "Kick-off answers", count: of("kickoff_answer").length, href: at("/plan#kickoff-h") },
    ...(themes ? [{ label: "Win themes", count: themes.text.split("\n").filter((l) => l.startsWith("- ")).length, href: at("/plan#kickoff-h") }] : []),
    { label: "Drafting notes", count: of("drafting_notes").length, presence: true, href: at("/drafting?notes=open") },
    { label: "Buyer answers", count: of("buyer_answer_this_question").length + of("buyer_answer_whole_rfp").length, href: at("/qa") },
    { label: "Expert replies", count: of("expert_reply").length, href: at(requirement ? `/drafting?requirement=${encodeURIComponent(requirement)}` : "/drafting") },
  ];
}
