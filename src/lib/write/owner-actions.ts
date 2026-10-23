import { eq } from "drizzle-orm";
import { z } from "zod";
import type { ActionPreview } from "@/lib/actions/define";
import { defineAction } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import type { Principal } from "@/lib/actions/principal";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { latestStepJob, startStep } from "@/lib/chain/steps";
import type { Db } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { closedRefusal } from "@/lib/draft/draft";
import { isJobLive } from "@/lib/extract/jobs";
import { count } from "@/lib/format/count";
import { actorName } from "@/lib/shell/people";
import { assignQuestionOwners, questionsInScope, undoOwnerBatch, type OwnerScope } from "./owners";
import { peopleNames } from "@/lib/people/roster";

/**
 * Requirement owners, defined once: the Draft page's owner picker, Plan's bulk
 * assign, its Undo and Fill from areas serve these through `serverAction` in
 * `app/rfps/[rfp_id]/drafting/owner-actions.ts`, and Triage's owner through
 * `app/rfps/[rfp_id]/requirements/actions.ts`; Ask runs the same definitions. A person's own
 * assign, one question or a group, comes back with Undo this turn (`lib/draft/drafting-undo.ts`);
 * the fill places owners by its own reading, so it can't be undone and says so on its card. The
 * page's Undo for a bulk assign stays the page's: the batch it takes back is in no view.
 */
type Said = { ok: boolean; message: string };
type Preview = ActionPreview | ActionRefusal;

const rfp_id = z.string().min(1).describe("The RFP's id.");
const owner_id = z.string().min(1).nullish().describe("The person's id, from the People view or who.team on Plan & assign, or null to clear the owner.");
const reason = z.string().nullish().describe("Why, in the person's words, kept on the record, or null for none.");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;
// "Mine" counts, the Today queue and the rail all read the owner, so the whole RFP refreshes, and Today.
const rfpAndToday = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, "/today"];

const nope = (message: string) => refuse("invalid_input", message);

/** The person a change names, as the page says it: "you" for the person making it. */
function nameOf(db: Db, owner: string | null, principal: Pick<Principal, "actor_id" | "person_id">): string {
  if (!owner) return "nobody";
  if (owner === principal.actor_id || owner === principal.person_id) return "you";
  const roster = peopleNames(db);
  return actorName(owner, roster);
}

/** A group as Plan's form names it: "unassigned", "all", or "section:" and the section's name. */
function scopeOf(group: string): OwnerScope | null {
  if (group === "unassigned") return { kind: "unassigned" };
  if (group === "all") return { kind: "all" };
  return group.startsWith("section:") && group.length > 8 ? { kind: "section", section: group.slice(8) } : null;
}

const scopeWords = (scope: OwnerScope, n: number) =>
  scope.kind === "unassigned" ? `the ${count(n, "question")} without a writer` : scope.kind === "all" ? `all ${count(n, "question")}` : scope.kind === "section" ? `the ${count(n, "question")} in ${scope.section}` : count(n, scope.kind === "rows" ? "requirement" : "question");

/** A question's person is its writer; Requirements' rows mix in instructions, whose person confirms TSI can comply. "Owner" on an RFP is the deal's (D-268). */
const roleOf = (scope: OwnerScope) => (scope.kind === "rows" ? "person" : "writer");

/** What an assign would do, or why it can't, read the way `assignQuestionOwners` reads it. */
function assignPreview(db: Db, i: { rfp_id: string; owner_id?: string | null }, scope: OwnerScope, principal: Principal, one?: string): Preview {
  const closed = closedRefusal(db, i.rfp_id, "changed");
  if (closed) return nope(closed);
  const owner = i.owner_id?.trim() || null;
  if (owner && owner !== principal.actor_id && !db.select({ id: people.person_id }).from(people).where(eq(people.person_id, owner)).get()) return nope("That person isn't in the roster.");
  const questions = questionsInScope(db, i.rfp_id, scope);
  if (scope.kind === "questions" && questions.length !== new Set(scope.requirement_ids).size) return nope("That isn't a question on this RFP. Read the Draft page again for its id.");
  if (scope.kind === "rows" && questions.length !== new Set(scope.requirement_ids).size) return nope("Only questions and instructions on this RFP take an owner. Read the Requirements page again for their ids.");
  if (!questions.length) return nope(scope.kind === "unassigned" ? "Every question already has a writer." : "No questions in that group.");
  const changing = questions.filter((q) => (q.proposed_domain_owner_id ?? null) !== owner);
  const noun = scope.kind === "rows" ? "requirement" : "question";
  const role = roleOf(scope);
  if (!changing.length) return nope(owner ? `${questions.length === 1 ? `That ${noun} already has` : `Those ${noun}s already have`} that ${role}.` : `Nothing to clear. No ${role} is set.`);
  const who = nameOf(db, owner, principal);
  const taken = changing.filter((q) => q.proposed_domain_owner_id).length;
  const what = one ?? scopeWords(scope, changing.length);
  return {
    says: !owner ? `Clear the ${role} of ${what}` : who === "you" ? `Make yourself the ${role} of ${what}` : `Make ${who} the ${role} of ${what}`,
    shows: { owner: owner ? who : null, questions: changing.length, already: questions.length - changing.length, from_other_owners: owner ? taken : 0 },
    versions: { [`owners:${i.rfp_id}`]: digest(changing.map((q) => [q.requirement_id, q.proposed_domain_owner_id ?? null])) },
    ...(scope.kind === "section" ? { from: "buyer_file" as const } : {}),
  };
}

function assign(db: Db, principal: Principal, i: { rfp_id: string; owner_id?: string | null; reason?: string | null }, scope: OwnerScope): Said & { batch?: string } {
  const owner = i.owner_id?.trim() || null;
  const result = assignQuestionOwners(db, { rfp_id: i.rfp_id, scope, owner_id: owner, actor_id: principal.actor_id, reason: i.reason ?? undefined });
  if (!result.ok) return { ok: false, message: result.error };
  const noun = scope.kind === "rows" ? "requirement" : "question";
  const what = (scope.kind === "questions" || scope.kind === "rows") && result.changed === 1 ? `this ${noun}` : count(result.changed, noun);
  const kept = result.unchanged ? ` ${count(result.unchanged, noun)} already had that ${roleOf(scope)}.` : "";
  return { ok: true, message: owner ? `Assigned ${what} to ${nameOf(db, owner, principal)}.${kept}` : `Cleared the ${roleOf(scope)} of ${what}.`, batch: result.correlation_id };
}

const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;

export const OWNER_ACTIONS = {
  owner_assign: defineAction({
    name: "owner_assign",
    title: "Assign a question's writer",
    describe: "Names who writes one question, as Writer under the question on Answers does, or clears its writer.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id: z.string().min(1).describe("The question's id, from the RFP's Draft page (sections[].questions[].requirement_id)."), owner_id, reason }),
    preview: (i, { db, principal }) => {
      const q = questionsInScope(db, i.rfp_id, { kind: "questions", requirement_ids: [i.requirement_id] })[0];
      return assignPreview(db, i, { kind: "questions", requirement_ids: [i.requirement_id] }, principal, q ? (q.source_label ?? `#${q.ordinal + 1}`) : undefined);
    },
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }) => assign(db, principal, i, { kind: "questions", requirement_ids: [i.requirement_id] }),
  }),

  /**
   * D-205: Triage's owner, on one row or the rows picked there. A question's owner writes it; an
   * instruction's owner confirms TSI can comply. The same owner Draft and Plan & assign read.
   */
  owner_assign_rows: defineAction({
    name: "owner_assign_rows",
    title: "Assign who is on requirements",
    describe: "Names who writes questions or confirms instructions from the Requirements page's rows, or clears it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_ids: z.array(z.string().min(1)).min(1).describe("Each question's or instruction's id, from the RFP's Requirements page (rows[].id)."),
      owner_id,
      reason,
    }),
    preview: (i, { db, principal }) => {
      const scope: OwnerScope = { kind: "rows", requirement_ids: i.requirement_ids };
      const rows = questionsInScope(db, i.rfp_id, scope);
      const one = rows.length === 1 && i.requirement_ids.length === 1 ? (rows[0].source_label ?? `#${rows[0].ordinal + 1}`) : undefined;
      return assignPreview(db, i, scope, principal, one);
    },
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }) => assign(db, principal, i, { kind: "rows", requirement_ids: i.requirement_ids }),
  }),

  /** The bulk act: a whole section, every question without an owner, or every question, to one person. */
  owner_assign_scope: defineAction({
    name: "owner_assign_scope",
    title: "Assign a group of questions",
    describe: "Names one writer for a group of questions (those without a writer, all, or a section's), as Assign questions on Plan & assign's Who's on it card does.",
    class: "show",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      group: z.string().describe('Which questions: "unassigned" for every question without a writer, "all" for every question, or "section:" and the section\'s name exactly as the Draft page lists it.'),
      owner_id: z.string().min(1).describe("The person's id, from the People view or who.team on Plan & assign."),
      reason,
    }),
    preview: (i, { db, principal }) => {
      const scope = scopeOf(i.group);
      return scope ? assignPreview(db, i, scope, principal) : nope("Choose which questions.");
    },
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }) => {
      const scope = scopeOf(i.group);
      return scope ? assign(db, principal, i, scope) : { ok: false, message: "Choose which questions." };
    },
  }),

  /** Undo for a bulk assign, on the page: the questions go back to who had them. */
  owner_undo_batch: defineAction({
    name: "owner_undo_batch",
    title: "Undo a group assign",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, batch: z.string().min(1) }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const result = undoOwnerBatch(db, { rfp_id: i.rfp_id, correlation_id: i.batch, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: `Put ${count(result.changed, "question")} back with ${result.changed === 1 ? "its" : "their"} previous writer.` };
    },
  }),

  /** "Fill from areas": never overwrites an owner a person chose. A background step (D-067) charged to the person who starts it. */
  owner_fill_from_areas: defineAction({
    name: "owner_fill_from_areas",
    title: "Fill writers from subject areas",
    describe: "Gives each question without a writer to the expert who owns its subject area, or to the RFP's writer when no expert does, in a background run.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => {
      const closed = closedRefusal(db, i.rfp_id, "changed");
      if (closed) return nope(closed);
      if (isJobLive(latestStepJob(db, i.rfp_id, "owner_fill"))) return nope("The owner fill is already running.");
      const open = questionsInScope(db, i.rfp_id, { kind: "unassigned" });
      if (!open.length) return nope("Every question already has a writer.");
      return {
        says: `Give the ${count(open.length, "question")} without a writer to their subject area's expert, or to the RFP's writer`,
        shows: { questions: open.length },
        versions: { [`owners:${i.rfp_id}`]: digest(open.map((q) => q.requirement_id)) },
      };
    },
    lasting: "The owners it places stay until someone changes them on the Draft page.",
    rfp: onRfp,
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      // The fill acts for whoever started it.
      const r = startStep(db, await gatewayOf(gateway), i.rfp_id, "owner_fill", { actor_id: principal.actor_id });
      return { ok: r.ok, message: r.message };
    },
  }),
};
