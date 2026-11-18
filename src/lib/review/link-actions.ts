import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { defineAction, seesLink, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { content_items, people, requirements, response_items, review_requests } from "@/lib/domain/schema";
import { emailLink, linkNote, type EmailOutcome } from "@/lib/email/send";
import { emailOn } from "@/lib/email/setting";
import { createReviewPacket } from "@/lib/library/recheck-packets";
import { monthDay } from "@/lib/format/date";
import { endOfDayOrNull } from "@/lib/time/zone";
import { makeExpertRequest } from "./expert-desk";
import { linkAgain } from "./expert-page";
import { createReviewRequest, revokeReviewRequest } from "./review-links";

/**
 * Review links, defined once: one answer's link from the Draft page, the
 * library entries an RFP cites sent to a reviewer or to their owners from Draft › Library used, and
 * withdrawing a link from Review. Each makes or ends a link a person opens with no account, and may
 * email it, so each is a confirm act: Ask never takes one, and Who does it names the page.
 *
 * A link's token is in its path, returned once to the person at the button and kept nowhere. The
 * results carry it only under `path`, `links` and `packets` (`TOKEN_KEYS`), which `runAction` strips
 * before anything else could read them; never the raw `token` the link functions return.
 */

/** The result the pages read: a sentence, and the links shown once to the person who made them. */
export interface LinkResult {
  ok: boolean;
  message: string;
  /** One answer's link, shown once: the token is never stored in clear. */
  path?: string;
  expires_at?: string;
  /** D-142: who the link went to by email, when it did. */
  emailed_to?: string | null;
  /** D-470: the link the expert already had, handed back to send again (it can be copied again on People). */
  again?: boolean;
}

export interface SendResult {
  ok: boolean;
  message: string;
  /** One link per item that got a request, shown once: tokens are never stored in clear. */
  links?: Array<{ content_item_id: string; path: string }>;
  failed?: Array<{ content_item_id: string; message: string }>;
  /** One packet link per owner, each shown once. */
  packets?: Array<{ reviewer: string; path: string; count: number; emailed?: boolean }>;
}

type Preview = ActionPreview | ActionRefusal;
const nope = (message: string) => refuse("invalid_input", message);

const rfp_id = z.string().min(1).describe("The RFP's id.");
const due_at = z.string().nullish().describe("The date it is due, as YYYY-MM-DD, or null for none.");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;

const personName = (db: Db, id: string) => db.select({ name: people.name }).from(people).where(eq(people.person_id, id)).get()?.name;
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** D-142. One line for several emails: who got them, or why the links are to paste. */
function emailNote(outcomes: EmailOutcome[], pasteNote: string): string {
  const sent = [...new Set(outcomes.flatMap((o) => (o.sent ? [o.to] : [])))];
  const not = outcomes.find((o) => !o.sent);
  if (!not) return sent.length ? `Emailed to ${sent.join(", ")}.` : pasteNote;
  return sent.length ? `Emailed to ${sent.join(", ")}. ${linkNote(not, pasteNote)}` : linkNote(not, pasteNote);
}

/** How the person gets the link: by email when it is on, else theirs to paste. */
const delivery = (db: Db) => (emailOn(db) ? "emailed" : "to paste");

/** One answer's version on this RFP, with the question it answers as the page names it. */
function answerOf(db: Db, rfp: string, response_item_id: string) {
  const a = db.select().from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
  if (!a || a.rfp_id !== rfp) return undefined;
  const q = db.select({ label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.requirement_id, a.requirement_id)).get();
  return { answer: a, named: q ? (q.label ?? `#${q.ordinal + 1}`) : "the question" };
}

/** The library entries named, each at its version, for a card. */
function entriesOf(db: Db, ids: readonly string[]) {
  return ids.length ? db.select({ id: content_items.content_item_id, title: content_items.title, version: content_items.version, owner_id: content_items.owner_id }).from(content_items).where(inArray(content_items.content_item_id, [...ids])).all() : [];
}

const entryVersions = (rows: { id: string; version: number }[]) => Object.fromEntries(rows.map((r) => [`content_items:${r.id}`, r.version]));

/** Who each entry goes to: its owner, else the fallback, else nobody (`sendToOwners`). */
function byOwner(rows: { id: string; owner_id: string | null }[], fallback: string | null) {
  const groups = new Map<string, string[]>();
  let skipped = 0;
  for (const r of rows) {
    const who = r.owner_id ?? fallback;
    if (!who) skipped++;
    else groups.set(who, [...(groups.get(who) ?? []), r.id]);
  }
  return { groups, skipped };
}

/** The entries a card lists, each for the person to uncheck. */
const listed = (rows: { id: string; title: string }[]) => rows.map((r) => ({ id: r.id, label: r.title }));

/** What the reviewer should check is the person's to write (`person`), so the card is drawn without it; the run refuses it empty. */
function sendPreview(db: Db, i: { content_item_ids: string[]; reviewer_person_id: string }): Preview {
  const rows = entriesOf(db, i.content_item_ids);
  if (!rows.length) return nope("Select items to send.");
  const who = personName(db, i.reviewer_person_id);
  if (!who) return nope("Choose a reviewer from the roster.");
  return {
    says: `Send ${count(rows.length, "library entry", "library entries")} to ${who} for review, one link each, ${delivery(db)}`,
    shows: { reviewer: who, items: listed(rows) },
    versions: entryVersions(rows),
  };
}

function ownersPreview(db: Db, i: { content_item_ids: string[]; fallback_person_id?: string | null }): Preview {
  const rows = entriesOf(db, i.content_item_ids);
  if (!rows.length) return nope("Select items to send.");
  const { groups, skipped } = byOwner(rows, i.fallback_person_id ?? null);
  if (!groups.size) return nope("None of these has an owner. Choose someone to send them to.");
  const names = [...groups.keys()].map((id) => personName(db, id) ?? "an owner");
  return {
    says: `Send ${count(rows.length - skipped, "entry", "entries")} to ${count(groups.size, "owner", "owners")} for review, one link each, ${delivery(db)}`,
    shows: { owners: names, items: listed(rows), left_out: skipped },
    versions: entryVersions(rows),
  };
}

function createPreview(db: Db, i: { rfp_id: string; response_item_id: string; reviewer_person_id: string }): Preview {
  const found = answerOf(db, i.rfp_id, i.response_item_id);
  if (!found) return nope("No such answer on this RFP.");
  const who = personName(db, i.reviewer_person_id);
  if (!who) return nope("Choose a reviewer from the roster.");
  return {
    says: `Send ${found.named}'s answer, version ${found.answer.version}, to ${who} for review on their expert link, ${delivery(db)}`,
    shows: { question: found.named, version: found.answer.version, reviewer: who },
    versions: { [`response_items:${found.answer.response_item_id}`]: digest(found.answer.version, found.answer.status) },
  };
}

function openLink(db: Db, rfp: string, review_id: string) {
  const row = db.select().from(review_requests).where(and(eq(review_requests.review_id, review_id), eq(review_requests.rfp_id, rfp))).get();
  return row?.status === "open" ? row : undefined;
}

function withdrawPreview(db: Db, i: { rfp_id: string; review_id: string }): Preview {
  const row = openLink(db, i.rfp_id, i.review_id);
  if (!row) return nope("Only an open link on this RFP can be withdrawn.");
  const who = personName(db, row.reviewer_person_id);
  return { says: `Withdraw this review from ${who ? `${who}'s` : "the"} link so it no longer opens`, versions: { [`review_requests:${row.review_id}`]: row.status } };
}

export const LINK_ACTIONS = {
  /** write-library-used.md "Send for review": one request per entry (D-018 links). It never changes trust: promotion stays a person's (rule 12). */
  review_link_send_entries: defineAction({
    name: "review_link_send_entries",
    title: "Send library entries for review",
    describe: "Sends the chosen library entries to one reviewer, one review link each, emailed when email is on; it never changes their trust.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      content_item_ids: z.array(z.string().min(1)).min(1, { error: "Select items to send." }).describe("The library entries' ids, from the RFP's Library used page."),
      reviewer_person_id: z.string().min(1, { error: "Choose a reviewer." }).describe("The reviewer's id, from the People list."),
      due_at,
      note: z.string().describe("What the reviewer should check, in the person's words."),
    }),
    rfp: onRfp,
    refresh: (i) => [`/rfps/${i.rfp_id}/drafting/library`, `/rfps/${i.rfp_id}`],
    person: [{ name: "note", label: "What the reviewer should check", required: true }],
    items: "content_item_ids",
    preview: (i, { db }) => sendPreview(db, i),
    run: async (i, { db, principal }): Promise<SendResult> => {
      const note = i.note.trim();
      if (!note) return { ok: false, message: "Say what the reviewer should check." };
      const due = endOfDayOrNull(i.due_at);
      const links: NonNullable<SendResult["links"]> = [];
      const failed: NonNullable<SendResult["failed"]> = [];
      const mailed: EmailOutcome[] = [];
      const titles = new Map(entriesOf(db, i.content_item_ids).map((t) => [t.id, t.title] as const));
      for (const id of i.content_item_ids) {
        const r = createReviewRequest(db, { target_type: "content_item", target_id: id, reviewer_person_id: i.reviewer_person_id, requested_by: principal.actor_id, requested_action: note, due_at: due });
        if (!r.ok) {
          failed.push({ content_item_id: id, message: r.message });
          continue;
        }
        links.push({ content_item_id: id, path: r.path });
        mailed.push(await emailLink(db, { kind: "library_review", person_id: i.reviewer_person_id, path: r.path, requested_by: principal.actor_id, review_ids: [r.request.review_id], due_at: due, expires_at: r.request.expires_at, topic: titles.get(id) }));
      }
      const n = links.length;
      return {
        ok: n > 0,
        message: n ? `${count(n, "item", "items")} sent for review. ${emailNote(mailed, "Nothing was emailed.")}` : (failed[0]?.message ?? "Nothing was sent for review."),
        links,
        failed,
      };
    },
  }),

  /**
   * Each entry goes to its own owner, one packet link per owner (D-048), the note on
   * every entry. An entry with no owner goes to `fallback_person_id` when one is given, and is left
   * out otherwise. Never changes trust.
   */
  review_link_send_to_owners: defineAction({
    name: "review_link_send_to_owners",
    title: "Send library entries to their owners for review",
    describe: "Sends each chosen library entry to its owner for review, one link per owner, emailed when email is on; it never changes their trust.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      content_item_ids: z.array(z.string().min(1)).min(1, { error: "Select items to send." }).describe("The library entries' ids, from the RFP's Library used page."),
      fallback_person_id: z.string().min(1).nullish().describe("Who gets the entries that have no owner, from the People list, or null to leave those out."),
      due_at,
      note: z.string().describe("What the owners should check, in the person's words."),
    }),
    rfp: onRfp,
    refresh: (i) => [`/rfps/${i.rfp_id}/drafting/library`, `/rfps/${i.rfp_id}`],
    person: [{ name: "note", label: "What the owners should check", required: true }],
    items: "content_item_ids",
    preview: (i, { db }) => ownersPreview(db, i),
    run: async (i, { db, principal }): Promise<SendResult> => {
      const note = i.note.trim().replace(/\.?$/, ".");
      if (note === ".") return { ok: false, message: "Say what the owners should check." };
      const { groups, skipped } = byOwner(entriesOf(db, i.content_item_ids), i.fallback_person_id ?? null);
      if (!groups.size) return { ok: false, message: "None of these has an owner. Choose someone to send them to." };
      const due = endOfDayOrNull(i.due_at);
      const packets: NonNullable<SendResult["packets"]> = [];
      const failed: string[] = [];
      const mailed: EmailOutcome[] = [];
      for (const [who, ids] of groups) {
        const name = personName(db, who);
        const r = createReviewPacket(db, { content_item_ids: ids, reviewer_person_id: who, requested_by: principal.actor_id, ask: (n, of) => (of > 1 ? `${note} It is ${n} of ${of} in this review.` : note), due_at: due });
        if (!r.ok) {
          failed.push(`${name ?? "An owner"}: ${r.message}`);
          continue;
        }
        const m = await emailLink(db, { kind: "library_review", person_id: who, path: r.path, requested_by: principal.actor_id, review_ids: r.review_ids, count: r.count, due_at: due, expires_at: r.expires_at });
        mailed.push(m);
        packets.push({ reviewer: name ?? "Owner", path: r.path, count: r.count, emailed: m.sent });
      }
      const sent = packets.reduce((n, p) => n + p.count, 0);
      const tail = [skipped && `${skipped} with no owner ${skipped === 1 ? "was" : "were"} left out`, failed.length && `not sent: ${failed.join("; ")}`].filter(Boolean).join("; ");
      return {
        ok: packets.length > 0,
        message: packets.length
          ? `${count(sent, "entry", "entries")} to ${count(packets.length, "owner", "owners")}, one link each. ${emailNote(mailed, "Nothing was emailed.")}${tail ? ` ${tail.charAt(0).toUpperCase()}${tail.slice(1)}.` : ""}`
          : (failed[0] ?? "Nothing was sent for review."),
        packets,
      };
    },
  }),

  /** D-018. A review link for one answer version. With email on (D-142) the reviewer gets it by email; otherwise the maker pastes it. */
  review_link_create: defineAction({
    name: "review_link_create",
    title: "Make a review link for an answer",
    describe: "Puts one answer version on the reviewer's one expert link, made and shown once if they have none; the reviewer needs no account.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "review_link_withdraw" },
    input: z.object({
      rfp_id,
      response_item_id: z.string().min(1).describe("The answer version's id, from the RFP's Draft page."),
      reviewer_person_id: z.string().min(1, { error: "Choose a reviewer." }).describe("The reviewer's id, from the People list."),
      requested_action: z.string().nullish().describe("What the reviewer should check, in the person's words, or null for a plain review."),
      due_at,
    }),
    rfp: onRfp,
    refresh: (i) => [`/rfps/${i.rfp_id}/review`],
    person: [{ name: "requested_action", label: "What the reviewer should check" }],
    preview: (i, { db }) => createPreview(db, i),
    run: async (i, { db, principal, forPerson }): Promise<LinkResult> => {
      if (!answerOf(db, i.rfp_id, i.response_item_id)) return { ok: false, message: "No such answer on this RFP." };
      const due = endOfDayOrNull(i.due_at);
      const result = makeExpertRequest(db, {
        target_type: "response_item",
        target_id: i.response_item_id,
        reviewer_person_id: i.reviewer_person_id,
        requested_by: principal.actor_id,
        requested_action: i.requested_action ?? undefined,
        due_at: due,
      });
      if (!result.ok) return { ok: false, message: result.message };
      const r = result.request;
      const who = personName(db, r.reviewer_person_id) ?? "them";
      // D-212: they already have a link on this RFP, so the answer is on it. Nothing new to hand over.
      if (!result.path) {
        // D-470: the sender gets that link here to send again, when Signet kept it.
        const kept = linkAgain(db, { person_id: r.reviewer_person_id, actor_id: principal.actor_id, sees: seesLink({ principal, forPerson }) });
        if (kept) return { ok: true, message: `This is on the link ${who} already has. Here it is, to send to them.`, path: kept.path, expires_at: kept.expires_at, emailed_to: null, again: true };
      }
      if (!result.path) return { ok: true, message: `On ${who}'s expert link now, which works until ${monthDay(result.expires_at)}. Tell them it is there. If they have lost the link, copy it again or make a new one on People › Expert links.`, expires_at: result.expires_at, emailed_to: null };
      const mailed = await emailLink(db, { kind: "answer_review", person_id: r.reviewer_person_id, path: result.path, requested_by: r.requested_by, review_ids: [r.review_id], rfp_id: r.rfp_id, due_at: r.due_at, expires_at: result.expires_at, topic: r.requested_action });
      return { ok: true, message: `Link made. ${result.replaced ? `${who}'s earlier link stopped working. ` : ""}${linkNote(mailed, "Nothing was sent.")}`, path: result.path, expires_at: result.expires_at, emailed_to: mailed.sent ? mailed.to : null };
    },
  }),

  /** Ends a link: it stops opening at once for the person holding it, outside the app, so it is a confirm act like making one (`go_no_go_unlink`). */
  review_link_withdraw: defineAction({
    name: "review_link_withdraw",
    title: "Withdraw a review link",
    describe: "Withdraws one open review or expert question from its link so it no longer opens; the request stays on the record.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, review_id: z.string().min(1).describe("The link's id, from the RFP's Review page.") }),
    rfp: onRfp,
    refresh: (i) => [`/rfps/${i.rfp_id}/review`],
    person: [],
    preview: (i, { db }) => withdrawPreview(db, i),
    run: (i, { db, principal }): LinkResult => {
      if (!openLink(db, i.rfp_id, i.review_id)) return { ok: false, message: "Only an open link on this RFP can be withdrawn." };
      const result = revokeReviewRequest(db, { review_id: i.review_id, actor_id: principal.actor_id });
      return { ok: result.ok, message: result.message };
    },
  }),
};
