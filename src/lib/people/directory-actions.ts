import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { Db } from "@/lib/domain/db";
import { domain_owners, people, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { emailLink, linkNote } from "@/lib/email/send";
import { createRecheckPacket, packetsToSend } from "@/lib/library/recheck-packets";
import { isClosed } from "@/lib/rfp/lifecycle";
import { hiddenRfp } from "@/lib/shell/missing";
import { assignQuestionOwners, writerRefusal } from "@/lib/write/owners";
import { writeExpertFor } from "@/lib/write/expert-undo";

import { leaversWithWork, nameSubjectPerson, setAway } from "./directory";
import { DAY_MS } from "@/lib/time/day";

const onTeam = (db: Db, person_id: string, actor_id: string) => !writerRefusal(db, person_id, actor_id, [{ kind: "question" }]);
const notWriter = (leaver: string, successor: string) => `${successor} covers ${leaver}'s area as an expert, not as a writer, so ${leaver}'s questions need a writer from the writing team. Give them one on each RFP's Plan.`;

/**
 * The expert directory's acts on Today (D-022, D-029), defined once.
 * The buttons serve these through `serverAction` in `app/today/directory-actions.ts` and
 * `recheck-actions.ts`; Ask runs the same definitions. Routing reads the directory everywhere, so
 * each act refreshes every page. Away and a named owner Ask sets itself, and Undo this turn takes
 * them back (`./directory-undo`); moving a leaver's work goes on a card; a recheck link is a person's.
 */
type Said = { ok: boolean; message: string };
type Preview = ActionPreview | ActionRefusal;

const nope = (message: string) => refuse("invalid_input", message);
const everywhere = () => ["/"];
const person_id = z.string().min(1).describe("The person's id, from People.");
const personRow = (db: Db, id: string) => db.select().from(people).where(eq(people.person_id, id)).get();
const what = (a: { domain: string; subject: string | null }) => a.subject ?? a.domain.replace(/_/g, " ");

/** A leaver's open questions, by the RFP each is on, and the RFPs that can't take them now: closed, or someone's practice RFP. */
function leaverPlan(db: Db, person: string, actor_id: string) {
  const leaver = leaversWithWork(db).find((l) => l.person_id === person);
  if (!leaver) return null;
  const byRfp = new Map<string, string[]>();
  for (const q of leaver.questions) byRfp.set(q.rfp_id, [...(byRfp.get(q.rfp_id) ?? []), q.requirement_id]);
  // D-509: the rows they are the expert for go back to the area's suggestion, which names who covers it now.
  const expertsByRfp = new Map<string, string[]>();
  for (const r of leaver.expert_rows) expertsByRfp.set(r.rfp_id, [...(expertsByRfp.get(r.rfp_id) ?? []), r.requirement_id]);
  const rfps = [...new Set([...byRfp.keys(), ...expertsByRfp.keys()])].map((id) => db.select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name, state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, id)).get()!);
  const skipped = rfps.filter((r) => isClosed(r.state) || hiddenRfp(db, r.id, actor_id));
  const moving = rfps.filter((r) => !skipped.includes(r));
  return { leaver, byRfp, expertsByRfp, moving, skipped };
}

export const DIRECTORY_ACTIONS = {
  person_set_away: defineAction({
    name: "person_set_away",
    title: "Mark someone away",
    describe: "Marks a person away through a day, so their questions go to the backup, or back when the day is null.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ person_id, until: z.string().nullish().describe("Their last day away, as YYYY-MM-DD, or null when they are back.") }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const p = personRow(db, i.person_id);
      if (!p) return refusal("person_missing");
      const until = i.until?.trim() || null;
      if ((p.away_until ?? null) === until) return nope(until ? `${p.name} is already away through then.` : `${p.name} is not marked away.`);
      return { says: until ? `Mark ${p.name} away through ${until}` : `Mark ${p.name} back`, versions: { [`people:${p.person_id}`]: digest(p.away_until) } };
    },
    run: (i, { db, principal }): Said => setAway(db, { person_id: i.person_id, until: i.until?.trim() || null, actor_id: principal.actor_id }),
  }),

  directory_name_person: defineAction({
    name: "directory_name_person",
    title: "Name an owner or backup for a subject area",
    describe: "Names the owner or backup for a subject area that has none, from Today's directory gaps.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      domain: z.string().min(1).describe("The area's domain, from Today's directory gap."),
      subject: z.string().nullish().describe("The subject area's name, or null for the whole domain."),
      line_of_business: z.string().nullish().describe("The line of business it covers, or null for every line."),
      role: z.enum(["primary", "backup"], { error: "Choose owner or backup." }).describe("primary for the owner, backup for the backup."),
      person_id: z.string().min(1, { error: "Choose a person." }).describe("The person's id, from People."),
    }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const p = personRow(db, i.person_id);
      if (!p) return refusal("person_missing");
      const area = db
        .select()
        .from(domain_owners)
        .where(and(eq(domain_owners.domain, i.domain), isNull(domain_owners.effective_to)))
        .all()
        .filter((r) => (r.subdomain ?? null) === (i.subject ?? null) && (r.line_of_business ?? null) === (i.line_of_business ?? null));
      if (area.some((r) => r.role_type === i.role)) return nope(`That subject area already has ${i.role === "primary" ? "an owner" : "a backup"}.`);
      return { says: `Name ${p.name} the ${i.role === "primary" ? "owner" : "backup"} for ${what({ domain: i.domain, subject: i.subject ?? null })}`, versions: { [`domain_owners:${i.domain}|${i.subject ?? ""}|${i.line_of_business ?? ""}`]: digest(area.map((r) => r.domain_owner_id).sort()) } };
    },
    run: (i, { db, principal }): Said => nameSubjectPerson(db, { domain: i.domain, subject: i.subject ?? null, line_of_business: i.line_of_business ?? null, role: i.role, person_id: i.person_id, actor_id: principal.actor_id }),
  }),

  /**
   * A leaver's open questions go to whoever covers their area now, one owner change per RFP. D-302:
   * only when that person is on the writing team; an expert is never a question's Writer.
   */
  people_move_leaver_work: defineAction({
    name: "people_move_leaver_work",
    title: "Move a leaver's questions",
    describe: "Gives every open question a person who left still owns to whoever covers their area now.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ person_id }),
    refresh: everywhere,
    preview: (i, { db, principal }): Preview => {
      const plan = leaverPlan(db, i.person_id, principal.actor_id);
      if (!plan) return nope("Nothing of theirs is open any more.");
      const { leaver, moving, skipped, byRfp } = plan;
      if (!leaver.successor) return nope(`Nobody covers ${leaver.name}'s area yet. Name an owner or backup first.`);
      if (!onTeam(db, leaver.successor.person_id, principal.actor_id)) return nope(notWriter(leaver.name, leaver.successor.name));
      const count = moving.reduce((n, r) => n + (byRfp.get(r.id)?.length ?? 0), 0);
      const experts = moving.reduce((n, r) => n + (plan.expertsByRfp.get(r.id)?.length ?? 0), 0);
      if (!count && !experts) return nope(`None of ${leaver.name}'s questions is on an RFP that can take a new owner.`);
      const skip = skipped.length ? `, leaving ${skipped.length === 1 ? "1 closed RFP" : `${skipped.length} closed RFPs`} as they are` : "";
      const work = [count && `${count} ${count === 1 ? "question" : "questions"}`, experts && `${experts} ${experts === 1 ? "requirement" : "requirements"} they are the expert for`].filter(Boolean).join(" and ");
      return {
        says: `Give ${work} of ${leaver.name}'s to ${leaver.successor.name} across ${moving.length === 1 ? "1 RFP" : `${moving.length} RFPs`}${skip}`,
        shows: { from: leaver.name, to: leaver.successor.name, rfps: moving.map((r) => r.name), skipped: skipped.map((r) => r.name) },
        versions: { [`leaver:${leaver.person_id}`]: digest(leaver.questions, leaver.expert_rows, leaver.successor.person_id) },
      };
    },
    lasting: "Each question's owner, and each row's expert, changes on its RFP; giving one back is done on its Draft or Requirements page.",
    run: (i, { db, principal }): Said => {
      const plan = leaverPlan(db, i.person_id, principal.actor_id);
      if (!plan) return { ok: false, message: "Nothing of theirs is open any more. Reload to see." };
      const { leaver, moving, byRfp, expertsByRfp } = plan;
      if (!leaver.successor) return { ok: false, message: `Nobody covers ${leaver.name}'s area yet. Name an owner or backup first.` };
      if (!onTeam(db, leaver.successor.person_id, principal.actor_id)) return { ok: false, message: notWriter(leaver.name, leaver.successor.name) };
      let moved = 0;
      // One id for the whole move, so the record reads as one act.
      const correlation_id = `leaver-${leaver.person_id}-${Date.now()}`;
      for (const rfp of moving) {
        const r = assignQuestionOwners(db, {
          rfp_id: rfp.id,
          scope: { kind: "questions", requirement_ids: byRfp.get(rfp.id) ?? [] },
          owner_id: leaver.successor.person_id,
          actor_id: principal.actor_id,
          reason: `${leaver.name} has left; ${leaver.successor.name} covers their area.`,
        });
        if (r.ok) moved += r.changed;
        // D-509: their expert rows go to the successor by name, so an instruction's gate stays theirs to confirm.
        const ids = expertsByRfp.get(rfp.id) ?? [];
        const rows = ids.length ? db.select().from(requirements).where(inArray(requirements.requirement_id, ids)).all() : [];
        for (const row of rows) writeExpertFor(db, row, `person:${leaver.successor.person_id}`, { actor_id: principal.actor_id, correlation_id, reason: `${leaver.name} has left; ${leaver.successor.name} covers their area.` });
        moved += rows.length;
      }
      return { ok: true, message: `Moved ${moved} ${moved === 1 ? "item" : "items"} from ${leaver.name} to ${leaver.successor.name}.` };
    },
  }),

  /** D-029: one recheck link for one owner. A person's to make: the link is returned once, and emailed when email is on (D-142). */
  recheck_packet_make: defineAction({
    name: "recheck_packet_make",
    title: "Make a recheck link",
    describe: "Makes one recheck link for one owner over every library entry of theirs that is due, emailed when email is on.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ owner_id: z.string().min(1).describe("The owner's person id, from Today's recheck list.") }),
    refresh: everywhere,
    person: [],
    preview: (i, { db }): Preview => {
      const packet = packetsToSend(db).find((p) => p.owner_id === i.owner_id);
      if (!packet) return nope("Nothing of theirs is due for a recheck, or it is already out on a link.");
      return { says: `Make a recheck link for ${packet.owner_name} over ${packet.items.length} ${packet.items.length === 1 ? "entry" : "entries"}`, versions: { [`recheck:${packet.owner_id}`]: digest(packet.items.map((x) => x.content_item_id)) } };
    },
    run: async (i, { db, principal }): Promise<Said & { path?: string; emailed_to?: string | null }> => {
      const requested_by = principal.actor_id;
      const r = createRecheckPacket(db, { owner_id: i.owner_id, requested_by });
      if (!r.ok) return r;
      const mailed = await emailLink(db, { kind: "recheck", person_id: i.owner_id, path: r.path, requested_by, review_ids: r.review_ids, count: r.count, expires_at: r.expires_at, due_at: new Date(Date.now() + 7 * DAY_MS).toISOString() });
      // The link is the button's alone (TOKEN_KEYS): Ask and an agent never get `path`.
      return { ok: true, message: `Link made for ${r.count} ${r.count === 1 ? "entry" : "entries"}. ${linkNote(mailed, "Nothing was sent.")}`, path: r.path, emailed_to: mailed.sent ? mailed.to : null };
    },
  }),
};
