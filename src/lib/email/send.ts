import { and, eq, gt, inArray, lt } from "drizzle-orm";
import { dueWords } from "@/lib/review/due-choice";
import { rfpShortName } from "@/lib/rfp/short-name";
import type { Db } from "@/lib/domain/db";
import { accounts, people, review_requests, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { monthDay, weekdayMonthDay } from "@/lib/format/date";
import { actorName } from "@/lib/shell/people";
import { firstName } from "@/lib/text/first-name";
import { mailer, siteUrl, type Env, type Mailer } from "./mailer";
import { emailOn } from "./setting";
import { recordEvent } from "@/lib/domain/events";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-142. The app emails a person the link it just made for them: an expert question, an answer
 * or library review, a recheck packet. Only people on People are ever emailed, and only at the
 * address on their row; a buyer never is. The link is in the email and nowhere else: the event
 * records who, what kind and which review rows, never the link. When email is off, not set up,
 * or the person has no address, the maker gets the link to paste, as before.
 */

export type LinkKind = "expert_question" | "answer_review" | "library_review" | "recheck" | "intake_route";

export interface LinkEmail {
  kind: LinkKind;
  person_id: string;
  /** `/r/<token>`: the path the act returned. */
  path: string;
  requested_by: string;
  review_ids: string[];
  rfp_id?: string | null;
  due_at?: string | null;
  expires_at?: string | null;
  count?: number;
  /** The question's subject or the entry's name. */
  topic?: string | null;
  body?: string | null;
}

export type EmailOutcome = { sent: true; to: string } | { sent: false; why: "off" | "no_address" | "failed"; to: string | null; message: string };

export interface EmailDeps {
  mailer?: Mailer;
  env?: Env;
  now?: Date;
}

/** The person who made the link, for the sign-off and Reply-To. */
function requester(db: Db, actor_id: string): { name: string; email: string | null } {
  const row = db.select({ name: people.name, email: people.email }).from(accounts).innerJoin(people, eq(people.person_id, accounts.person_id)).where(eq(accounts.actor_id, actor_id)).get();
  if (row) return row;
  const name = actorName(actor_id);
  const byName = db.select({ email: people.email }).from(people).where(eq(people.name, name)).get();
  return { name, email: byName?.email ?? null };
}

function rfpName(db: Db, rfp_id: string | null | undefined): string | null {
  if (!rfp_id) return null;
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  return rfp ? rfpShortName(rfp) : null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The subject line and body for one link. Plain text: it reads the same in every mail app. */
export function composeLinkEmail(input: LinkEmail & { url: string; to_name: string; from_name: string; rfp: string | null }): { subject: string; text: string } {
  const n = input.count ?? 1;
  const hi = `Hi ${firstName(input.to_name)},`;
  const due = input.due_at ? `It is due by ${dueWords(input.due_at)}. ` : "";
  const expiry = input.expires_at ? `The link is for you alone and works until ${monthDay(input.expires_at)}.` : "The link is for you alone.";
  const close = `${due}${expiry} Reply to this email to reach ${input.from_name}.\n\nSignet`;
  const topic = input.topic?.trim();
  switch (input.kind) {
    case "expert_question": {
      const body = input.body?.trim();
      // Signet Lite B6: several questions to one expert go in one email, each question in its words.
      if (n > 1)
        return {
          subject: `${plural(n, "question")} from ${input.from_name}${input.rfp ? ` about ${input.rfp}` : ""}`,
          text: `${hi}\n\n${input.from_name} has ${plural(n, "question")} for you${input.rfp ? ` about ${input.rfp}` : ""}:\n\n${body ?? ""}\n\nAnswer them here, on any device: ${input.url}\n\n${close}`,
        };
      const greeted = body && /^(hi|hello|dear)\b/i.test(body);
      const ask = body || `${input.from_name} has a question for you${input.rfp ? ` about ${input.rfp}` : ""}: ${topic ?? "see the link"}.`;
      return {
        subject: `Question from ${input.from_name}${topic ? `: ${topic}` : ""}`,
        text: `${greeted ? "" : `${hi}\n\n`}${ask}\n\nAnswer here, on any device: ${input.url}\n\n${close}`,
      };
    }
    case "intake_route":
      // D-176: the routing note itself, already greeted and signed by its body; the link goes under it.
      return {
        subject: topic ? `For your review: ${topic}` : `${input.from_name} routed an opportunity to you`,
        text: `${input.body?.trim() ?? `${hi}\n\n${input.from_name} routed an opportunity to you.`}\n\nSay pursue, pass, or that someone else should look, on any device: ${input.url}\n\n${close}`,
      };
    case "answer_review":
      return {
        subject: `Review an answer${input.rfp ? ` for ${input.rfp}` : ""}`,
        text: `${hi}\n\n${input.from_name} asked you to review an answer${input.rfp ? ` for ${input.rfp}` : ""}${topic ? `: ${topic}` : "."}\n\nOpen it here: ${input.url}\n\nApprove it, edit it, or send it back with a question. ${close}`,
      };
    case "library_review":
      return {
        subject: n > 1 ? `Review ${plural(n, "library answer")}` : `Review a library answer${topic ? `: ${topic}` : ""}`,
        text: `${hi}\n\n${input.from_name} asked you to review ${n > 1 ? plural(n, "library answer") : "a library answer"}${n === 1 && topic ? `: ${topic}` : "."}\n\nOpen ${n > 1 ? "them" : "it"} here: ${input.url}\n\n${close}`,
      };
    case "recheck":
      return {
        subject: `${plural(n, "library answer")} ${n === 1 ? "is" : "are"} due for a recheck`,
        text: `${hi}\n\n${plural(n, "library answer")} you own ${n === 1 ? "is" : "are"} due for a recheck. For each one, approve it if it is still correct or edit it if something changed.\n\nOpen ${n > 1 ? "them" : "it"} here: ${input.url}\n\n${close}`,
      };
  }
}

function record(db: Db, actor: { type: "user" | "system"; id: string }, sent: boolean, input: { kind: LinkKind | "reminder"; person_id: string; review_ids: string[]; rfp_id?: string | null; reminder_of?: string; message?: string }) {
  recordEvent(db, {
    correlation_id: input.review_ids[0] ?? `email-${crypto.randomUUID()}`,
    rfp_id: input.rfp_id ?? null,
    actor_type: actor.type,
    actor_id: actor.id,
    event_type: sent ? "email.sent" : "email.failed",
    new_state: sent ? "sent" : "failed",
    reason: sent ? null : (input.message ?? null),
    related_object_type: "person",
    related_object_id: input.person_id,
    metadata: { kind: input.kind, review_ids: input.review_ids, ...(input.reminder_of ? { reminder_of: input.reminder_of } : {}) },
  });
}

/** Emails one person the link just made for them, when email is on. Never throws. */
export async function emailLink(db: Db, input: LinkEmail, deps: EmailDeps = {}): Promise<EmailOutcome> {
  const m = deps.mailer ?? mailer();
  const env = deps.env ?? process.env;
  const person = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  const to = person?.name ?? null;
  if (!emailOn(db, m, env)) return { sent: false, why: "off", to, message: "" };
  if (!person?.email?.includes("@")) return { sent: false, why: "no_address", to, message: `${to ?? "They"} ${to ? "has" : "have"} no email address on People.` };
  const from = requester(db, input.requested_by);
  const mail = composeLinkEmail({ ...input, url: `${siteUrl(env)}${input.path}`, to_name: person.name, from_name: from.name, rfp: rfpName(db, input.rfp_id) });
  const r = await m.send({ to: person.email, subject: mail.subject, text: mail.text, replyTo: from.email });
  record(db, { type: "user", id: input.requested_by }, r.ok, { ...input, message: r.ok ? undefined : r.message });
  return r.ok ? { sent: true, to: person.name } : { sent: false, why: "failed", to: person.name, message: r.message };
}

/**
 * What the maker reads after the act. Sent: who got it. Otherwise the link is theirs to paste,
 * with the reason when email is on but this one didn't go.
 */
export function linkNote(outcome: EmailOutcome, pasteNote: string): string {
  if (outcome.sent) return `Emailed to ${outcome.to}.`;
  if (outcome.why === "off") return pasteNote;
  if (outcome.why === "no_address") return `${outcome.message} Nothing was emailed: paste the link to them.`;
  return `The email to ${outcome.to ?? "them"} did not go (${outcome.message}). Paste the link to them.`;
}

/**
 * D-142 reminders. Once, when a link that went by email passes its due date with the review
 * still open, the person gets a short reminder that points back to that email. The reminder
 * carries no link: only the first email does, since the app never keeps one.
 */
export async function sendReminders(db: Db, deps: EmailDeps = {}): Promise<number> {
  const m = deps.mailer ?? mailer();
  const env = deps.env ?? process.env;
  const now = deps.now ?? new Date();
  if (!emailOn(db, m, env)) return 0;
  const since = new Date(now.getTime() - 60 * DAY_MS).toISOString();
  const events = db.select().from(workflow_events).where(and(inArray(workflow_events.event_type, ["email.sent", "email.failed"]), gt(workflow_events.event_at, since))).all();
  const reminded = new Set(events.map((e) => (e.metadata as { reminder_of?: string }).reminder_of).filter(Boolean));
  let n = 0;
  for (const e of events) {
    const meta = e.metadata as { kind?: string; review_ids?: string[] };
    if (e.event_type !== "email.sent" || meta.kind === "reminder" || reminded.has(e.event_id) || !meta.review_ids?.length || !e.related_object_id) continue;
    const open = db
      .select()
      .from(review_requests)
      .where(and(inArray(review_requests.review_id, meta.review_ids), eq(review_requests.status, "open"), lt(review_requests.due_at, now.toISOString()), gt(review_requests.expires_at, now.toISOString())))
      .all();
    if (!open.length) continue;
    const person = db.select().from(people).where(eq(people.person_id, e.related_object_id)).get();
    if (!person?.email?.includes("@")) continue;
    const from = requester(db, e.actor_id);
    const what = meta.kind === "expert_question" ? "question" : meta.kind === "recheck" ? "recheck" : meta.kind === "intake_route" ? "opportunity" : "review";
    const r = await m.send({
      to: person.email,
      subject: `Reminder: the ${what} from ${from.name} was due ${monthDay(open[0].due_at!)}`,
      text: `Hi ${firstName(person.name)},\n\nThe ${what} ${from.name} sent you on ${monthDay(e.event_at)} was due ${weekdayMonthDay(open[0].due_at!)} and is still open. The link is in that email and works until ${monthDay(open[0].expires_at)}. Reply to this email if you cannot get to it.\n\nSignet`,
      replyTo: from.email,
    });
    record(db, { type: "system", id: "email.sendReminders" }, r.ok, { kind: "reminder", person_id: person.person_id, review_ids: open.map((o) => o.review_id), rfp_id: e.rfp_id, reminder_of: e.event_id, message: r.ok ? undefined : r.message });
    // A failed reminder is recorded too, so a relay that refuses doesn't get asked every hour.
    reminded.add(e.event_id);
    if (r.ok) n++;
  }
  return n;
}

/** A test email to one address, for the owner checking the relay. */
export async function sendTestEmail(db: Db, input: { to_name: string; to: string | null; actor_id: string }, deps: EmailDeps = {}): Promise<{ ok: boolean; message: string }> {
  const m = deps.mailer ?? mailer();
  const env = deps.env ?? process.env;
  if (!m.configured()) return { ok: false, message: "The server has no relay yet. Add SMTP_URL and EMAIL_FROM in Railway." };
  if (!siteUrl(env)) return { ok: false, message: "The server does not know its own address. Add APP_URL in Railway." };
  if (!input.to?.includes("@")) return { ok: false, message: "Your People row has no email address." };
  const r = await m.send({
    to: input.to,
    subject: "Signet test email",
    text: `Hi ${firstName(input.to_name)},\n\nThis is the test you asked for from Settings › System. Links the app emails open at ${siteUrl(env)}.\n\nSignet`,
  });
  return r.ok ? { ok: true, message: `Sent to ${input.to}. Check that it arrived, and not in junk.` } : { ok: false, message: `The relay refused it: ${r.message}` };
}
