import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { SpendCeilingError } from "@/lib/ai-gateway/contracts";
import { mentionedIn } from "@/lib/ask/mentions";
import type { Db } from "@/lib/domain/db";
import { accounts, domain_owners, people, requirements, response_items } from "@/lib/domain/schema";
import { coverFor, isAway, rfpLob } from "@/lib/people/directory";
import { label } from "@/lib/rfp/labels";
import { dayInZone, teamZone } from "@/lib/time/zone";
import { draftSmeQuestion, ownedDomains, routeToOwner } from "./sme";

/**
 * WO-ask step 2 (S2d-3): drafting a question to an expert, defined once. Ask runs it, as the person,
 * and Undo this turn takes it back while it still waits (`withdrawDraftedQuestion`). It drafts the
 * question as Review's "Ask an expert" does (AI-TASK-011) and leaves it waiting for a person to
 * approve sending it on Review: nothing is sent, and no review link is made. The page's own button
 * still drafts through its server action; sending stays a person's act on Review.
 *
 * Who is asked is the subject area's routing, as on the page, unless the person named the expert
 * (`to`) by picking them with @ in their own message on this turn. The act reads that from the
 * turn's saved message on the server, never from the model's input or anything Ask read, so a
 * name planted in a buyer's file or an expert's reply can never choose who is asked (R-44). Someone
 * away, or who can't be asked any more, is refused with who covers the area instead. Every check
 * runs before the drafter's model call, which is charged to the person under the turn.
 */

const rfp_id = z.string().min(1).describe("The RFP's id.");

const Input = z.object({
  rfp_id,
  requirement_id: z.string().min(1).describe("The question's id, from the RFP's requirements, Document or Answers page."),
  open_question: z.string().trim().min(5).max(600).describe("What the expert needs to settle, in the person's words."),
  // Nullable, not only optional: the model fills every field it is given, so null is how it leaves one out.
  domain: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .nullish()
    .describe("The subject area as Review names it, such as pricing or information_security. Null only with `to`: it is then the area that person answers for."),
  to: z
    .string()
    .min(1)
    .max(100)
    .nullish()
    .describe('The id of someone the person picked with @ in this message, as "I mentioned" lists them, or null to let the subject area pick who is asked. Never anyone else.'),
});
type Input = z.output<typeof Input>;

const today = () => dayInZone(new Date(), teamZone());
/** "Oct 14": a day as People shows who is away. */
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const area = (domain: string) => label(domain).toLowerCase();

function requirementOn(db: Db, i: Pick<Input, "rfp_id" | "requirement_id">) {
  return db
    .select()
    .from(requirements)
    .where(and(eq(requirements.requirement_id, i.requirement_id), eq(requirements.rfp_id, i.rfp_id)))
    .get();
}

/** The subject areas a person answers for on this RFP's line of business (or every line). */
function areasOf(db: Db, person_id: string, lob: string | null): string[] {
  const rows = db
    .select({ domain: domain_owners.domain, lob: domain_owners.line_of_business })
    .from(domain_owners)
    .where(and(eq(domain_owners.person_id, person_id), isNull(domain_owners.effective_to)))
    .all();
  return [...new Set(rows.filter((r) => r.lob === null || r.lob === lob).map((r) => r.domain))].sort();
}

/**
 * Who the question goes to and on which subject area, or the refusal that stops it. `to` must be
 * someone the person picked on this turn, still on People with a sign-in that isn't turned off, and
 * not away; the area is the one given, or the only one they answer for.
 */
function routed(db: Db, i: Input, turn_id: string | undefined): { domain: string; to?: string; name: string } | ActionRefusal {
  const lob = rfpLob(db, i.rfp_id);
  const owned = ownedDomains(db);
  if (i.domain && !owned.includes(i.domain)) return refuse("invalid_input", `domain: nobody answers for "${i.domain}". Review's areas: ${owned.join(", ")}.`);
  if (!i.to) {
    if (!i.domain) return refuse("invalid_input", `domain: name the subject area. Review's areas: ${owned.join(", ")}.`);
    return { domain: i.domain, name: routeToOwner(db, i.domain, { lob }).name };
  }
  // A form error, never a sentence for the person: they named nobody the model put here. The model
  // makes `to` null, so the subject area picks, or tells them to pick the person they named with @.
  const mentioned = turn_id ? mentionedIn(db, turn_id) : [];
  const picked = mentioned.find((m) => m.person_id === i.to);
  if (!picked)
    return refuse(
      "invalid_input",
      mentioned.length
        ? `to: only someone picked with @ in this message: ${mentioned.map((m) => `${m.name} (${m.person_id})`).join(", ")}. Otherwise make it null and the subject area picks who is asked.`
        : "to: nobody was picked with @ in this message, so make it null and the subject area picks who is asked. If the person named someone in their own words, draft nothing and tell them to pick that person with @.",
    );
  const theirs = areasOf(db, i.to, lob);
  let domain = i.domain ?? undefined;
  if (!domain) {
    if (theirs.length > 1) return refuse("invalid_input", `domain: ${picked.name} answers for more than one area: ${theirs.join(", ")}. Name the one this question is about.`);
    domain = theirs[0];
    if (!domain) return refuse("invalid_input", `domain: ${picked.name} answers for no subject area on file. Name the area. Review's areas: ${owned.join(", ")}.`);
  }
  const cover = (who: string) => {
    const c = coverFor(db, domain, { lob }).ask;
    return c && c.person_id !== who ? c.name : null;
  };
  const person = db.select().from(people).where(eq(people.person_id, i.to)).get();
  const off = person && db.select({ at: accounts.turned_off_at }).from(accounts).where(eq(accounts.person_id, person.person_id)).get()?.at;
  if (!person || off) return refusal("sme_to_gone", { who: picked.name, area: area(domain), cover: cover(i.to) });
  if (isAway(person, today())) return refusal("sme_to_away", { who: person.name, until: day(person.away_until!), area: area(domain), cover: cover(i.to) });
  return { domain, to: person.person_id, name: person.name };
}

/** The question as Undo names it ("4.2", or "#34" by place where the RFP numbers nothing). */
const nameOf = (r: { source_label: string | null; ordinal: number }) => r.source_label ?? `#${r.ordinal + 1}`;

export const SME_ACTIONS = {
  sme_question_draft: defineAction({
    name: "sme_question_draft",
    title: "Draft a question to an expert",
    describe: "Drafts a question to a subject expert about one RFP question, left waiting on Review for a person to approve sending it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: Input,
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}/review`],
    // A marked conversation may put it on a card (ASK_ACTS_MARKED=cards): the card says who it goes to, read as the press will.
    preview: (i, { db, principal }) => {
      const requirement = requirementOn(db, i);
      if (!requirement) return refuse("invalid_input", "requirement_id: that question isn't on this RFP.");
      const r = routed(db, i, principal.turn_id);
      if ("ok" in r) return r;
      return {
        says: `Draft a question to ${r.name} about ${nameOf(requirement)}. It waits on Review for a person to approve sending it.`,
        versions: { [`requirements:${requirement.requirement_id}`]: digest(requirement.status, r.domain, r.to ?? null) },
      };
    },
    run: async (i, { db, principal, gateway }) => {
      const requirement = requirementOn(db, i);
      if (!requirement) return refuse("invalid_input", "requirement_id: that question isn't on this RFP.");
      const r = routed(db, i, principal.turn_id);
      if ("ok" in r) return r;
      const answer = db
        .select({ id: response_items.response_item_id })
        .from(response_items)
        .where(eq(response_items.requirement_id, requirement.requirement_id))
        .orderBy(desc(response_items.version))
        .get();
      // The gateway is the app's unless an eval run stores or replays the drafter's call; it is loaded only when the act runs.
      const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
      let drafted: Awaited<ReturnType<typeof draftSmeQuestion>>;
      try {
        drafted = await draftSmeQuestion(db, g, {
          ...(answer ? { response_item_id: answer.id } : { requirement_id: requirement.requirement_id }),
          domain: r.domain,
          open_question: i.open_question,
          correlation_id: principal.correlation_id,
          ...(r.to ? { to: r.to } : {}),
          actor: { actor_id: principal.actor_id },
        });
      } catch (err) {
        // As answer_revise: the allowance by name, and a drafter whose answer never fit (logged by the gateway) as the act failing.
        if (err instanceof SpendCeilingError) return refusal("drafter_stopped", { scope: err.scope });
        if (err instanceof Error && err.name === "GenerateError") return refusal("act_failed", { act: "Draft a question to an expert" });
        throw err;
      }
      // The drafter's own reason is the model's words, so the person reads the app's sentence instead.
      if (!drafted.ok) return refusal("act_failed", { act: "Draft a question to an expert" });
      const to = drafted.recipient.person_id ? `to ${drafted.recipient.name} ` : "";
      const who = drafted.recipient.person_id ? "approve sending it" : "pick who to ask and approve sending it";
      return { ok: true as const, message: `Drafted a question ${to}about ${nameOf(requirement)}. It waits on Review for a person to ${who}.` };
    },
  }),
};
