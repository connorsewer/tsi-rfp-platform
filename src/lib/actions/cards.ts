import { mayEdit, mayRun } from "@/lib/auth/may";
import { randomUUID } from "node:crypto";
import { isAgentActor } from "@/lib/domain/actor-kind";
import { and, desc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { askActsOn } from "@/lib/ask/flag";
import { UNTRUSTED_SOURCES, type UntrustedSource } from "@/lib/ask/untrusted";
import { decideProposed } from "@/lib/changes/proposed";
import { chargeOf, chargeTo } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { accounts, agent_requests, ask_conversations, ask_turns, people, proposed_changes, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { Tx } from "@/lib/domain/tx";
import { isClosed } from "@/lib/rfp/lifecycle";
import { rfpShortName } from "@/lib/rfp/short-name";
import { actorName } from "@/lib/shell/people";
import { sha256Hex } from "@/lib/text/hash";
import { practiceIds } from "@/lib/tour/practice-scope";
import { once } from "./calls";
import { ACT_PAGE, fillRoute } from "./act-page";
import { shownHref } from "@/lib/shell/team-features";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { checkAction, contextInput, refreshOf, runAction, TOKEN_KEYS, type ActionDef, type ActionPreview, type PersonField, type PersonForm, type PersonKind, type PersonOffer, type PersonOption, type Who } from "./define";
import { appendEvent } from "./events";
import { rfpPageTaking } from "./page-acts";
import { canonical } from "./preview";
import type { Principal, RationaleFrom } from "./principal";
import { isActionRefusal, refuse, type ActionRefusal } from "./refusal";
import { closedRefusal, movedOn, refusal } from "./refusals";
import { REGISTRY } from "./registry";
import { bidHref } from "@/lib/library/inbox-bids";
import { addedBidKey } from "@/lib/library/proposal-upload";
import { MESSAGE, resolveSource, sameQuote, theirWords, type SourceQuote } from "./wording";

/**
 * A card is an act waiting for a person's press: a typed change, kept in
 * `proposed_changes` beside the text changes, with the input it will run, the preview it showed,
 * the versions that preview read, and a seal. The server makes every card (`mintCard`); the model
 * only asks for one, so it never draws a button. Every press goes through `press`, which draws the
 * preview again, refuses a version that moved, applies the person's edits, and runs the act for
 * the person pressing through `runAction`. The AI SDK's toolApproval is not used: its signature
 * breaks on an edit and it has no staleness check.
 *
 * A `show` act gets a card, and so does a `do` act with no reverse (step 2): D-181's do runs with
 * Undo, so one Undo this turn couldn't reverse waits for a person's press instead, and the card says
 * it can't be undone. A `confirm` card is the always-human form (rules.ts rule 12, DESIGN.md:326,
 * WO-ask): Ask makes it with the act's person fields empty (`confirmable`), and only the
 * person's press fills them, in their own words or picked from the act's list.
 */

export type Card = typeof proposed_changes.$inferSelect & { action: string };
export type Minted = { ok: true; card_id: string; says: string; from?: ActionPreview["from"] };
/**
 * `card_id` names the fresh card a "fresh" press made in the old one's place. `link` is a link the act made, for the
 * card's maker alone, shown once as its button shows it; `result` never holds one.
 */
export type Pressed = {
  ok: true;
  message: string;
  refresh: string[];
  result?: unknown;
  version?: number | null;
  target?: { target_type: string; target_id: string };
  card_id?: string;
  link?: { path: string; expires_at: string | null };
  /** The links an act made one per record (`links`) or one per owner (`packets`), each named, for the card's maker alone. */
  links?: PressedLink[];
  /** D-398: a file the act made for the maker to download (its page route records the download), and words for them to copy. */
  download?: { path: string; name: string };
  copy?: string;
};
/** One of several links a press made, shown once in the maker's browser and stored nowhere. `label` names its record or its owner. */
export type PressedLink = { path: string; expires_at: string | null; label: string | null };
/**
 * `seen_version` is the version of an answer or entry the person read a text change against; an act card has none.
 * "fresh" makes a stale act card again as things are now, in its place.
 */
export type PressInput = { card_id: string; decision: "accepted" | "rejected" | "fresh"; edits?: Record<string, unknown>; seen_version?: number };

type Sealed = Pick<Card, "proposed_change_id" | "action" | "action_input" | "preview" | "versions_read" | "created_by" | "batch_id" | "rfp_id">;
const sealOf = (c: Sealed) => sha256Hex(canonical([c.proposed_change_id, c.action, c.action_input, c.preview, c.versions_read, c.created_by, c.batch_id, c.rfp_id]));

/**
 * Whether an act can go on a card: a show act or a do act. A do act Undo this turn couldn't reverse
 * always goes on one (D-181's press rule); one it could reverse runs, unless a marked conversation
 * puts acts on cards (`ASK_ACTS_MARKED=cards`, `lib/ask/acts.ts`). A confirm act waits for step 3's
 * always-human form, and the line has no card. An act that proposes words never goes on one: the
 * proposal is itself what the person decides (`proposes`).
 */
export const cardable = (def: Pick<ActionDef, "class" | "proposes">) => !def.proposes && (def.class === "show" || def.class === "do");

/**
 * D-181: a batch of always-human decisions comes only from the clean answers, so the Library's bulk trust decision has no card;
 * Ask makes one card per entry, or gives the bulk bar. D-196: a requirements list is confirmed beside the RFP's own pages, in the
 * person's read of them, so it has no card either: Ask names who confirms it and where.
 */
export const NO_CONFIRM_CARD: readonly string[] = ["library_bulk_decide_trust", "rfp_requirements_confirm", "requirement_words_confirm"];

/**
 * A confirm act that goes on Ask's always-human card. It names its person fields (`person`, an empty list when
 * the press alone is the person's word) and draws a preview. Only Ask makes one, in a person's own conversation: `cardable`
 * is the outside agent's door (`lib/agent/acts.ts`) and stays show and do, so an agent never makes one (D-189).
 */
export const confirmable = (def: Pick<ActionDef, "class" | "preview"> & { name?: string; person?: readonly PersonField[] }) =>
  def.class === "confirm" && !!def.person && !!def.preview && !NO_CONFIRM_CARD.includes(def.name ?? "");

/** The person fields Ask's call named, which only the person fills: a card is never made holding one. */
function personIn(def: ActionDef, raw: unknown): string[] {
  const given = (raw ?? {}) as Record<string, unknown>;
  return (def.person ?? []).map((f) => f.name).filter((name) => given[name] !== undefined);
}

const filled = (value: unknown) =>
  Array.isArray(value) ? value.length > 0 : typeof value === "string" ? value.trim() !== "" : typeof value === "boolean" ? value : value !== undefined && value !== null;

/** The fields a person writes words in: only these can carry a reason, so only these say where it came from. */
const WORDS: ReadonlySet<PersonKind> = new Set(["words", "line"]);

/**
 * D-181 rule 12: where an always-human act's reason came from, worked out here and never taken from the press: picked from the
 * act's list when every reason the person gave is one of its `reasons` word for word, else typed. None when they gave no words:
 * a pick, a number or a ticked box is the person's choice, never a reason.
 */
export function rationaleFrom(person: readonly PersonField[], values: Record<string, unknown>): RationaleFrom | null {
  const given = person.filter((f) => WORDS.has(f.kind ?? "words") && typeof values[f.name] === "string" && (values[f.name] as string).trim() !== "");
  if (!given.length) return null;
  return given.every((f) => f.reasons?.includes((values[f.name] as string).trim())) ? "list" : "typed";
}

/** A field's options on the card: the preview's, drawn from the record, else the act's own. */
const optionsOf = (f: PersonField, offers: ActionPreview["offers"]): readonly PersonOption[] | null => offers?.[f.name]?.options ?? f.options ?? null;

/**
 * Whether the card asks for this field now: the preview didn't leave it off, and any other choice it waits
 * on holds one of its values, or differs from the app's suggestion. A field not asked is never sent, and never required.
 */
export function askedNow(f: PersonField, values: Record<string, unknown>, offers: ActionPreview["offers"]): boolean {
  if (offers?.[f.name]?.asked === false) return false;
  if (!f.when) return true;
  const picked = values[f.when.field];
  if (typeof picked !== "string" || picked === "") return false;
  if (f.when.is) return f.when.is.includes(picked);
  const suggested = offers?.[f.when.field]?.suggested;
  return !!f.when.differs && !!suggested && picked !== suggested && !(offers?.[f.when.field]?.agrees ?? []).includes(picked);
}

/** What a field the person left empty, or wasn't asked, is sent to the act as, when its input needs a value: none of their words. */
const EMPTY: Partial<Record<PersonKind, unknown>> = { words: "", line: "", lines: [], check: false, picks: [], leave_out: [] };

/** A link the act made, out of its result: for the card's maker alone, and never left in what the result says elsewhere. */
function splitLink(result: unknown, labels: ReadonlyMap<string, string> = new Map()): { link: Pressed["link"] | null; links: PressedLink[]; rest: unknown } {
  if (!result || typeof result !== "object" || Array.isArray(result)) return { link: null, links: [], rest: result };
  const r = result as Record<string, unknown>;
  const link = typeof r.path === "string" ? { path: r.path, expires_at: typeof r.expires_at === "string" ? r.expires_at : null } : null;
  // An act that makes a link per record, or a packet per owner, shows each once: by the record the card listed, or by its owner.
  const rows = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> & { path: string } => !!x && typeof x === "object" && typeof (x as { path?: unknown }).path === "string") : []);
  const at = (x: Record<string, unknown>) => (typeof x.expires_at === "string" ? x.expires_at : null);
  const links: PressedLink[] = [
    ...rows(r.links).map((l) => ({ path: l.path, expires_at: at(l), label: typeof l.content_item_id === "string" ? (labels.get(l.content_item_id) ?? null) : null })),
    ...rows(r.packets).map((p) => ({ path: p.path, expires_at: at(p), label: typeof p.reviewer === "string" ? (typeof p.count === "number" ? `${p.reviewer} · ${p.count === 1 ? "1 entry" : `${p.count} entries`}` : p.reviewer) : null })),
  ];
  return { link, links, rest: Object.fromEntries(Object.entries(r).filter(([key]) => !(TOKEN_KEYS as readonly string[]).includes(key))) };
}

/** D-398: a file to download and words to copy, out of the result, for the card's maker alone. */
function splitHanded(result: unknown, rfp_id: string | null): { download: Pressed["download"] | null; copy: string | null; kept: unknown } {
  if (!result || typeof result !== "object" || Array.isArray(result)) return { download: null, copy: null, kept: result };
  const { download: d, copy_text, ...kept } = result as Record<string, unknown>;
  const file = d as { path?: unknown; name?: unknown } | undefined;
  // Only a path on the card's own RFP, which the act built from its checked input; the route checks the person again.
  const download = rfp_id && file && typeof file.path === "string" && file.path.startsWith(`/rfps/${encodeURIComponent(rfp_id)}/`) && typeof file.name === "string" ? { path: file.path, name: file.name } : null;
  return { download, copy: typeof copy_text === "string" ? copy_text : null, kept };
}

/** Whether a card of this act can still be pressed: an act card, or Ask's always-human card. */
const onCard = (def: ActionDef) => cardable(def) || confirmable(def);

const sameVersions = (a: Record<string, number | string> | null, b: Record<string, number | string>) => canonical(a ?? {}) === canonical(b);

/**
 * The words an always-human card's wording came from, read from the record: the act's own
 * (its preview's `quotes`), then the record Ask named (`source`, or "message" for the person's message on the card's turn).
 * Null when Ask named one that holds no words, or one of a practice RFP the card's maker can't see. Read the same way, as the
 * maker, when the card is made, drawn and pressed, so the words beside Ask's wording can't drift between them.
 */
function quotesOf(db: Db, drawn: ActionPreview, source: string | null, turn_id: string | undefined, maker: string): SourceQuote[] | null {
  const own = [...(drawn.quotes ?? [])];
  if (!source) return own;
  const named = resolveSource(db, source, turn_id, maker);
  return named ? [...own, named] : null;
}

/** What a card stored of its wording's source: the quotes it showed and the record Ask named. */
const storedWording = (preview: unknown): { quotes: SourceQuote[]; source: string | null } => {
  const p = (preview ?? {}) as { quotes?: unknown; source?: unknown };
  return { quotes: Array.isArray(p.quotes) ? (p.quotes as SourceQuote[]) : [], source: typeof p.source === "string" ? p.source : null };
};

/** Whether the words a card's wording came from still read as the card showed them. */
function sameWording(db: Db, card: Card, drawn: ActionPreview): boolean {
  const stored = storedWording(card.preview);
  const now = quotesOf(db, drawn, stored.source, card.batch_id, card.created_by);
  return !!now && now.length === stored.quotes.length && now.every((q, i) => sameQuote(q, stored.quotes[i]));
}

/**
 * Makes a card for an act that goes on one (`cardable`): the input is checked as a run would check it (who, the closed
 * RFP), the preview drawn, and the card stored on the turn (its batch is the principal's
 * correlation id) with one `proposed_change.proposed` event. The same tool call sent again gets
 * the same card; `keep` keeps what the caller made of it beside the card's call.
 */
export async function mintCard<S extends z.ZodType>(
  db: Db,
  def: ActionDef<S, unknown>,
  principal: Principal,
  raw: unknown,
  opts: { idempotency_key?: string; reason?: string; keep?: (minted: Minted) => unknown; source?: string | null } = {},
): Promise<Minted | ActionRefusal> {
  const confirm = confirmable(def as ActionDef);
  if (!cardable(def) && !confirm)
    throw new Error(`${def.name} is a ${def.class} act; only a show or do act, or a confirm act with its person fields, gets a card.`);
  if (!def.preview) throw new Error(`${def.name} has no preview, so it cannot be put on a card.`);
  const preview = def.preview;

  const mint = async (): Promise<Minted | ActionRefusal> => {
    if (confirm) {
      // D-181 rule 12: only a person's own conversation makes the always-human card, and never with the person's own fields filled.
      if (principal.via !== "ask") return refusal("card_confirm_ask_only");
      const held = personIn(def as ActionDef, raw);
      if (held.length) return refusal("card_person_field", { fields: held.join(", ") });
    }
    const checked = checkAction(def, principal, raw, db, confirm ? contextInput(def as ActionDef) : def.input);
    if (!checked.ok) return checked;
    const input = checked.input as Record<string, unknown>;
    const drawn = await preview(checked.input, { db, principal });
    if (isActionRefusal(drawn)) return drawn;
    // Words that are the record go on the card only beside the words they came from, read from the record.
    const source = def.wording ? (opts.source ?? null) : null;
    const quotes = def.wording ? quotesOf(db, drawn, source, principal.turn_id ?? principal.correlation_id, principal.actor_id) : null;
    if (def.wording && !quotes?.length) return refusal("card_no_source", { own: !!def.ownSource });
    // D-421: the words are the person's own, from their message, never a record Ask read or Ask's rewording of them.
    if (def.messageOnly && (source !== MESSAGE || !quotes!.every((q) => def.wording!.every((f) => typeof input[f.name] !== "string" || theirWords(input[f.name] as string, q.words)))))
      return refusal("card_not_their_words");
    const card: Sealed = {
      proposed_change_id: randomUUID(),
      action: def.name,
      action_input: input,
      // Where the sentence's words came from when nobody at TSI wrote them, so the card can say so.
      preview: { says: drawn.says, shows: drawn.shows ?? null, ...(drawn.from ? { from: drawn.from } : {}), ...(quotes ? { quotes, source } : {}) },
      versions_read: drawn.versions,
      created_by: principal.actor_id,
      batch_id: principal.correlation_id,
      rfp_id: def.rfp?.(checked.input) ?? null,
    };
    db.transaction((tx) => storeCard(tx, principal, card, drawn.says, opts.reason?.trim() || null));
    return { ok: true, card_id: card.proposed_change_id, says: drawn.says, ...(drawn.from ? { from: drawn.from } : {}) };
  };
  return opts.idempotency_key ? once(db, { key: opts.idempotency_key, action: def.name, principal }, mint, opts.keep) : mint();
}

/** Stores a card as made, sealed, with its one `proposed_change.proposed` event on the principal's turn. */
function storeCard(tx: Tx, principal: Principal, card: Sealed, says: string, reason: string | null) {
  tx.insert(proposed_changes)
    .values({ ...card, source: "chat", target_type: "action", target_id: card.action, base_version: 0, base_text: "", current_version: 0, proposed_text: says, reason, seal: sealOf(card) })
    .run();
  appendEvent(tx, principal, {
    rfp_id: card.rfp_id,
    event_type: "proposed_change.proposed",
    new_state: "pending",
    related_object_type: "proposed_change",
    related_object_id: card.proposed_change_id,
    metadata: { source: "chat", batch_id: card.batch_id, action: card.action, count: 1 },
  });
}

const byName = (name: string): ActionDef | undefined => (Object.hasOwn(REGISTRY, name) ? (REGISTRY[name as keyof typeof REGISTRY] as unknown as ActionDef) : undefined);

/**
 * A person on a card, by name: from the roster when they have an account (whatever their id looks
 * like), else a `first.last` id read as a name (CONVENTIONS.actorIds), else `otherwise`, never an id.
 */
function nameOf(db: Db, actor_id: string, otherwise: string): string {
  const named = db.select({ name: people.name }).from(accounts).innerJoin(people, eq(people.person_id, accounts.person_id)).where(eq(accounts.actor_id, actor_id)).get()?.name;
  return named ?? (/^[a-z]+\.[a-z]+$/.test(actor_id) ? actorName(actor_id) : otherwise);
}

const makerOf = (db: Db, actor_id: string) => nameOf(db, actor_id, "the person who asked for it");

/** Who decided a card, by name: the same word live and after a reload. */
const deciderOf = (db: Db, actor_id: string | null | undefined) => (actor_id ? nameOf(db, actor_id, "someone") : "someone");

/** A sentence ends once: an act's own message usually does already. */
const ended = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/**
 * A decided card's one line, the same live and after a reload. `said` is the act's own
 * sentence, frozen as it was spoken on the press (`metadata.said` on the card's accepted event), so
 * no later wording rewrites what an old card says happened.
 */
const DECIDED = {
  accepted: (said: string, by: string) => `${ended(said)} Recorded by ${by}.`,
  /** Pressed, then taken back by Undo this turn. */
  undone: (said: string, by: string, undoer: string) => `${ended(said)} Recorded by ${by}, undone by ${undoer}.`,
  dismissed: (by: string) => `Dismissed by ${by}. Nothing changed.`,
  /** Still waiting when Undo this turn left it (`leaveTurnCards`). */
  left: (by: string) => `Left when ${by} undid this turn. Nothing changed.`,
};

/** Which request gate a press on this card needs: its act's `who`, so a super admin's act still asks for the admin password (D-075). */
export function pressGate(db: Db, card_id: string, lookup: (name: string) => ActionDef | undefined = byName): Who {
  const action = db.select({ action: proposed_changes.action }).from(proposed_changes).where(eq(proposed_changes.proposed_change_id, card_id)).get()?.action;
  return (action && lookup(action)?.who) || "writer";
}

/** An outside agent made the card, through its key (D-189): `agent.<name>`. */
const byAgent = (card: Pick<Card, "created_by">) => isAgentActor(card.created_by);

/**
 * D-189. Who an outside agent's card was filed for, and the request that holds it, as the
 * request stored them when the card was made: never read from the key, which may have moved since.
 */
function filedFor(db: Db, card_id: string): { actor_id: string; request_id: string } | null {
  const row = db
    .select({ actor_id: agent_requests.on_behalf_of, request_id: agent_requests.request_id })
    .from(agent_requests)
    .where(and(eq(agent_requests.kind, "act"), sql`json_extract(${agent_requests.object_ids}, '$[0]') = ${card_id}`))
    .get();
  return row ?? null;
}

/**
 * Whether the card's conversation has read text from outside TSI (D-181). A press
 * runs the act as Ask ran it, so what it writes says so, as an act Ask runs itself does.
 */
function markedCard(db: Db, card: Pick<Card, "batch_id">): boolean {
  return !!db.select({ at: ask_conversations.marked_at }).from(ask_turns).innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id)).where(eq(ask_turns.turn_id, card.batch_id)).get()?.at;
}

/**
 * An act's own `{ ok: false }` in the one shape: it couldn't take the input the card gave it, and
 * says why in its own words. A plain `{ ok: false }` can't say whether the input or the record was
 * the trouble, so it reads as `invalid_input`; an act that knows the record moved on refuses with
 * `refuse("moved_on" | "stale_card", …)`, which passes through with its code and status.
 */
function refusalOf(result: unknown): ActionRefusal {
  if (isActionRefusal(result)) return result;
  const r = (result ?? {}) as { message?: unknown; error?: unknown };
  const said = [r.message, r.error].find((s): s is string => typeof s === "string" && s.trim() !== "");
  return said ? refuse("invalid_input", said) : refusal("card_bad_input");
}

/**
 * Who a press runs as. The maker presses on the card's turn, so every event the press writes names that turn, as an act Ask
 * ran does, and a card from a conversation that read outside text says so on what it writes, whoever presses it. A card Ask
 * made is Ask's whatever surface presses it, so its press always runs via Ask; an outside agent's keeps D-189's record.
 */
function pressPrincipal(db: Db, principal: Principal, card: Card, agent: { request_id: string } | null): Principal {
  const turned: Principal = agent ? { ...principal, correlation_id: `agent-request-${agent.request_id}` } : { ...principal, via: "ask", correlation_id: card.batch_id, turn_id: card.batch_id };
  return markedCard(db, card) ? { ...turned, marked: true } : turned;
}
/**
 * One press on a card, for the person pressing. Every refusal has the one shape, with a code. A
 * text change goes to `decideProposed` against the version the person read it against (the
 * review sends it; else the one it was proposed on), exactly as one change on the page does, owner rule included: a proposed change to an answer is the RFP's, as
 * on the review page, so any writer may decide one whoever's turn proposed it. An act card is its
 * maker's. An act is checked in order: the card is still
 * pending, it is the presser's own card (a shared conversation is read only, D-190), it is still sealed as
 * made, the person may run it, the preview drawn again read the same versions (else `moved_on`),
 * and the edits touch only fields the card offers. Then it runs through `runAction`. The card's
 * maker presses on the card's turn, so their Undo this turn finds what it wrote; anyone else
 * presses on their own correlation id, so the maker's Undo never reverses someone else's act. A
 * run that refuses leaves the card waiting. `gateway` is the app's unless an eval run stores or
 * replays the model calls the act sets off (Draft all's drafts).
 */
export async function press(db: Db, principal: Principal, body: PressInput, lookup: (name: string) => ActionDef | undefined = byName, gateway?: AiGateway): Promise<Pressed | ActionRefusal> {
  const row = db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, body.card_id)).get();
  if (!row) return refusal("card_gone");
  if (row.decision !== "pending") return refusal("card_decided", { decision: row.decision });
  // A press is a person's: an outside agent, a task or a routine never presses a card (D-181).
  if (principal.via !== "ask" && principal.via !== "button") return refusal("card_not_person");
  if (!mayEdit(principal.role)) return refusal("role_writer");

  if (row.action === null) {
    const decision = body.decision;
    if (decision === "fresh") return refusal("request_shape", { says: "Only an act's card is made fresh." });
    const text = typeof body.edits?.text === "string" ? body.edits.text : undefined;
    const decided = await chargeTo(chargeOf(principal), async () =>
      decideProposed(db, {
        change_id: row.proposed_change_id,
        decision,
        actor_id: principal.actor_id,
        edited_text: text,
        // The version the review showed them (its newer words, when the answer moved on), else the one it was proposed on.
        seen_version: body.seen_version ?? row.current_version,
      }),
    );
    if (!decided.ok) return refuse(decided.code ?? "invalid_input", decided.message);
    return { ok: true, message: decided.message, refresh: [row.rfp_id ? `/rfps/${row.rfp_id}` : "/content"], version: decided.version, target: decided.target };
  }

  const card = row as Card;
  // D-189: an outside agent's card is pressed only by the person it was filed for, as its request holds them, at a page's
  // button in Today, and on the request's correlation, so the request and the act it ran read as one. The agent makes any fresh one.
  const agent = byAgent(card) ? filedFor(db, card.proposed_change_id) : null;
  if (byAgent(card)) {
    if (!agent || principal.via !== "button" || agent.actor_id !== principal.actor_id) return refusal("card_agent_theirs", { owner: agent ? nameOf(db, agent.actor_id, "the person it was filed for") : "the person it was filed for" });
    if (body.decision === "fresh") return refusal("card_agent_fresh");
  }
  const mine = !agent && card.created_by === principal.actor_id;
  if (!agent && !mine) return refusal("card_not_mine", { owner: makerOf(db, card.created_by) });
  // A fresh card goes on the maker's turn, in the old one's place: only the maker makes one.
  if (body.decision === "fresh" && !mine) return refusal("card_fresh_theirs", { owner: makerOf(db, card.created_by) });
  const on = pressPrincipal(db, principal, card, agent);
  if (card.seal !== sealOf(card)) return refusal("card_sealed");
  const def = lookup(card.action);
  // An always-human card is only ever Ask's: an outside agent's card is never a confirm act's (`confirmable`).
  const confirm = !!def && !agent && confirmable(def);
  if (!def || !(cardable(def) || confirm)) return refusal("card_uncardable");
  const input = card.action_input ?? {};

  const decide = (decision: "accepted" | "rejected") =>
    db
      .update(proposed_changes)
      .set({ decision, decided_by: principal.actor_id, decided_at: new Date().toISOString() })
      .where(and(eq(proposed_changes.proposed_change_id, card.proposed_change_id), eq(proposed_changes.decision, "pending")))
      .run().changes === 1;
  // A press that lost the race to another says what the card became, read again: dismissed or pressed.
  const lost = () => refusal("card_decided", { decision: db.select({ d: proposed_changes.decision }).from(proposed_changes).where(eq(proposed_changes.proposed_change_id, card.proposed_change_id)).get()?.d ?? "accepted" });
  const record = (decision: "accepted" | "rejected", metadata: Record<string, unknown> = {}) =>
    chargeTo(chargeOf(on), () => appendEvent(db, on, {
      rfp_id: card.rfp_id,
      event_type: decision === "accepted" ? "proposed_change.accepted" : "proposed_change.rejected",
      previous_state: "pending",
      new_state: decision,
      related_object_type: "proposed_change",
      related_object_id: card.proposed_change_id,
      metadata: { source: card.source, batch_id: card.batch_id, action: card.action, ...metadata },
    }));

  if (body.decision === "fresh") return fresh(db, on, principal, card, def, lost);

  // Leaving a card changes nothing, so it needs no more than a person who can write.
  if (body.decision === "rejected") {
    if (!decide("rejected")) return lost();
    record("rejected");
    return { ok: true, message: DECIDED.dismissed(deciderOf(db, principal.actor_id)), refresh: refreshOf(def, input as z.output<z.ZodType>) };
  }

  // An always-human card holds only what Ask gave it: the person's own fields arrive with the press, below.
  const checked = checkAction(def, principal, input, db, confirm ? contextInput(def) : def.input);
  // The card's own input no longer passing is how things stand, as the card already says (`staleOf`); an edit that doesn't pass is the form's.
  if (!checked.ok) return checked.code === "invalid_input" ? refusal("card_bad_input") : checked;
  const now = await def.preview?.(checked.input, { db, principal });
  // A preview that can't be drawn now (the record is gone, or the act would change nothing) is a card that moved on.
  if (now && isActionRefusal(now)) return refuse("moved_on", now.message);
  if (!now || !sameVersions(card.versions_read, now.versions)) {
    const what = movedOn(card.versions_read, now?.versions);
    return agent ? refusal("card_agent_moved_on", { what }) : movedOnFor(db, card, mine, what);
  }
  if (confirm && def.wording && !sameWording(db, card, now)) return movedOnFor(db, card, mine, WORDS_MOVED);

  const edits = body.edits ?? {};
  const changed = Object.keys(edits).filter((k) => canonical(edits[k]) !== canonical(input[k]));
  // An always-human card offers the person's own fields, and the records it lists, which a press may only take some away from.
  const offered: readonly string[] = [...(def.editable ?? []), ...(confirm ? [...(def.person ?? []).map((f) => f.name), ...(def.wording ?? []).map((f) => f.name), ...(def.items ? [def.items] : [])] : [])];
  const fixed = changed.filter((k) => !offered.includes(k));
  if (fixed.length) return refusal("card_fixed");
  const edited = { ...input, ...edits };
  if (confirm && def.items && changed.includes(def.items)) {
    const listed = Array.isArray(input[def.items]) ? (input[def.items] as unknown[]).map((v) => canonical(v)) : [];
    const kept = Array.isArray(edited[def.items]) ? (edited[def.items] as unknown[]) : null;
    if (!kept || kept.some((v) => !listed.includes(canonical(v)))) return refusal("card_fixed");
    if (!kept.length) return refusal("card_items_none");
  }
  // A list the person leaves records out of names only records the card listed, and never all of them (D-181: the clean answers).
  const leaving = confirm ? (def.person ?? []).find((f) => f.kind === "leave_out") : undefined;
  if (leaving && changed.includes(leaving.name)) {
    const listed = (itemsOf(now) ?? []).map((i) => i.id);
    const left = edited[leaving.name];
    if (!Array.isArray(left) || left.some((v) => typeof v !== "string" || !listed.includes(v))) return refusal("card_fixed");
    if (new Set(left).size >= listed.length) return refusal("card_items_none");
  }
  if (confirm) {
    const shape = def.input instanceof z.ZodObject ? (def.input.shape as Record<string, z.ZodType>) : {};
    for (const f of def.person ?? []) {
      if (f.kind === "leave_out") continue;
      // A field the card doesn't ask for now isn't the person's to send: what they typed before switching their pick is dropped.
      if (!askedNow(f, edited, now.offers)) delete edited[f.name];
      const value = edited[f.name];
      const kind = f.kind ?? "words";
      if (value === undefined && Object.hasOwn(EMPTY, kind) && !shape[f.name]?.safeParse(undefined).success) edited[f.name] = EMPTY[kind];
      // A pick is one the card offered: a person, an RFP or a choice the record didn't offer can't be pressed in.
      const options = f.kind === "choice" || f.kind === "picks" ? optionsOf(f, now.offers) : null;
      const picked = f.kind === "picks" ? (Array.isArray(value) ? value : []) : [value];
      if (options && picked.some((v) => typeof v === "string" && v !== "" && !options.some((o) => o.value === v))) return refusal("card_fixed");
    }
    const missing = (def.person ?? []).find((f) => f.required && f.kind !== "leave_out" && askedNow(f, edited, now.offers) && !filled(edited[f.name]));
    if (missing)
      return missing.kind === "choice" && missing.noun
        ? refusal("card_person_unchosen", { noun: missing.noun })
        : missing.kind === "choice" || missing.kind === "picks"
        ? refusal("card_person_unpicked", { field: missing.label })
        : missing.kind === "check"
          ? refusal("card_person_unticked", { field: missing.label })
          : refusal("card_person_missing", { field: missing.label });
  }
  const from = confirm ? rationaleFrom(def.person ?? [], edited) : null;
  // D-189: an agent's card reached the person's button, but its input came from the agent, so it is held to what only a
  // button sends, and to D-132's practice RFPs, as it was when the agent made it.
  if (agent) {
    const theirs = def.buttonOnly?.(edited as z.output<z.ZodType>);
    if (theirs) return theirs;
    if (card.rfp_id && practiceIds(db).has(card.rfp_id)) return refusal("card_gone");
  }

  if (!decide("accepted")) return lost();
  // What the act writes from here, so a reader can tell later whether Undo this turn took it back.
  const before = db.select({ at: sql<number>`coalesce(max(${workflow_events.sequence}), 0)` }).from(workflow_events).get()?.at ?? 0;
  let result: unknown;
  try {
    // A link the act makes comes back for the card's maker, a person, as at its button, and for nobody else.
    // Words that are the record name the card they were pressed on, its source, and what the person changed.
    const wording = confirm && def.wording ? { card: card.proposed_change_id, source: storedWording(card.preview).source, edited: changed.filter((k) => def.wording!.some((f) => f.name === k)) } : null;
    const as: Principal = { ...on, ...(from ? { rationale_from: from } : {}), ...(wording ? { wording } : {}) };
    result = await runAction(def, as, edited, { db, ...(gateway ? { gateway } : {}), ...(mine ? { forPerson: true as const } : {}) });
  } catch (err) {
    reopen(db, card.proposed_change_id);
    throw err;
  }
  const failed = isActionRefusal(result) || (result as { ok?: unknown } | null)?.ok === false;
  if (failed) {
    reopen(db, card.proposed_change_id);
    return refusalOf(result);
  }
  // An intake act words its result as a notice.
  const message = (result as { message?: unknown; notice?: unknown } | null)?.message ?? (result as { notice?: unknown } | null)?.notice;
  const said = typeof message === "string" && message.trim() ? message : "Done.";
  // Only the maker's press is on the card's turn, so only it is Undo this turn's to take back.
  const wrote = mine
    ? db
        .select({ id: workflow_events.event_id })
        .from(workflow_events)
        .where(and(gt(workflow_events.sequence, before), eq(workflow_events.actor_id, on.actor_id), sql`json_extract(${workflow_events.metadata}, '$.turn_id') = ${card.batch_id}`))
        .all()
        .map((e) => e.id)
    : [];
  record("accepted", { edited: changed, said, ...(wrote.length ? { wrote } : {}), ...(from ? { rationale_from: from } : {}) });
  const { link, links, rest } = splitLink(result, new Map((itemsOf(now) ?? []).map((i) => [i.id, i.label] as const)));
  const { download, copy, kept } = splitHanded(rest, card.rfp_id);
  return { ok: true, message: said, refresh: refreshOf(def, edited as z.output<z.ZodType>), result: kept, ...(link && mine ? { link } : {}), ...(links.length && mine ? { links } : {}), ...(download && mine ? { download } : {}), ...(copy !== null && mine ? { copy } : {}) };
}

/** A card whose records moved on, in the sentence its reader can act on: the maker makes a fresh one, anyone else hears who can. */
function movedOnFor(db: Db, card: Card, mine: boolean, what: string): ActionRefusal {
  return mine ? refusal("card_moved_on", { what }) : refusal("card_moved_on_theirs", { what, owner: makerOf(db, card.created_by) });
}

/**
 * "Make a fresh card". The card's own input is checked and its preview drawn again as
 * things are now, with no model call, and the fresh card is stored on the same turn (its batch), so
 * Undo this turn and the conversation find it. The old card closes as dismissed with `replaced_by`,
 * in the same transaction, and nothing reads it as a dismissal: the panel draws the fresh card in
 * its place, Activity says it was replaced (`activity/undid.ts`), and Today's done list leaves it
 * out. An act that can't be drawn now refuses with its own sentence, and the old card waits.
 */
async function fresh(db: Db, on: Principal, principal: Principal, card: Card, def: ActionDef, lost: () => ActionRefusal): Promise<Pressed | ActionRefusal> {
  const checked = checkAction(def, principal, card.action_input ?? {}, db, contextInput(def));
  if (!checked.ok) return checked.code === "invalid_input" ? refusal("card_bad_input") : checked;
  const drawn = await def.preview?.(checked.input, { db, principal });
  if (!drawn) return refusal("card_uncardable");
  if (isActionRefusal(drawn)) return refuse("moved_on", drawn.message);
  // A fresh card shows its wording beside the words of the same source, as they read now.
  const source = def.wording ? storedWording(card.preview).source : null;
  const quotes = def.wording ? quotesOf(db, drawn, source, card.batch_id, card.created_by) : null;
  if (def.wording && !quotes?.length) return refusal("card_source_gone");
  const next: Sealed = {
    proposed_change_id: randomUUID(),
    action: card.action,
    action_input: checked.input as Record<string, unknown>,
    preview: { says: drawn.says, shows: drawn.shows ?? null, ...(drawn.from ? { from: drawn.from } : {}), ...(quotes ? { quotes, source } : {}) },
    versions_read: drawn.versions,
    created_by: card.created_by,
    batch_id: card.batch_id,
    rfp_id: card.rfp_id,
  };
  // Charged to the maker's turn, so both events name it, as a press's do.
  const made = chargeTo(chargeOf(on), () => db.transaction((tx) => {
    const closed = tx
      .update(proposed_changes)
      .set({ decision: "rejected", decided_by: principal.actor_id, decided_at: new Date().toISOString() })
      .where(and(eq(proposed_changes.proposed_change_id, card.proposed_change_id), eq(proposed_changes.decision, "pending")))
      .run().changes;
    if (!closed) return false;
    appendEvent(tx, on, {
      rfp_id: card.rfp_id,
      event_type: "proposed_change.rejected",
      previous_state: "pending",
      new_state: "rejected",
      related_object_type: "proposed_change",
      related_object_id: card.proposed_change_id,
      metadata: { source: card.source, batch_id: card.batch_id, action: card.action, replaced_by: next.proposed_change_id },
    });
    storeCard(tx, on, next, drawn.says, card.reason);
    return true;
  }));
  if (!made) return lost();
  return { ok: true, message: drawn.says, refresh: [], card_id: next.proposed_change_id };
}

/**
 * Dismisses every act card a turn left waiting (Undo this turn), so nothing from an
 * undone turn can be pressed later. Each is left as a press of Dismiss leaves it, with its own event,
 * which names the turn undone. Returns how many it dismissed.
 */
export function leaveTurnCards(db: Db, principal: Principal, turn_id: string): number {
  const waiting = db
    .select()
    .from(proposed_changes)
    .where(and(eq(proposed_changes.batch_id, turn_id), isNotNull(proposed_changes.action), eq(proposed_changes.decision, "pending")))
    .all();
  let left = 0;
  for (const card of waiting) {
    const decided = db
      .update(proposed_changes)
      .set({ decision: "rejected", decided_by: principal.actor_id, decided_at: new Date().toISOString() })
      .where(and(eq(proposed_changes.proposed_change_id, card.proposed_change_id), eq(proposed_changes.decision, "pending")))
      .run().changes;
    if (!decided) continue;
    appendEvent(db, principal, {
      rfp_id: card.rfp_id,
      event_type: "proposed_change.rejected",
      previous_state: "pending",
      new_state: "rejected",
      related_object_type: "proposed_change",
      related_object_id: card.proposed_change_id,
      metadata: { source: card.source, batch_id: card.batch_id, action: card.action, undoes_turn: turn_id },
    });
    left++;
  }
  return left;
}

/** A run that refused or failed leaves the card waiting, for the person to press again or leave. */
function reopen(db: Db, card_id: string) {
  db.update(proposed_changes)
    .set({ decision: "pending", decided_by: null, decided_at: null })
    .where(and(eq(proposed_changes.proposed_change_id, card_id), eq(proposed_changes.decision, "accepted")))
    .run();
}

/**
 * The page a card's act changes, for its "Go to it".
 * An act's refresh paths name what it touches rather than where a person sees it (most plan acts
 * refresh the whole RFP), so each act Ask puts on a card names its page here, and `acts.test.ts`
 * holds every one to a page with a view. Any other act lands on its first refresh path.
 */
const LANDS_ON: Record<string, (rfp_id: string | null, input: Record<string, unknown> | null) => string | null> = {
  plan_draw: (r) => r && `/rfps/${r}/plan`,
  plan_sort_forms: (r) => r && `/rfps/${r}/plan`,
  plan_move_form: (r) => r && `/rfps/${r}/plan`,
  plan_save_kickoff_answers: (r) => r && `/rfps/${r}/plan`,
  // D-558: Undo of Confirm tier and plan lands where the tier and plan are confirmed again.
  plan_unconfirm: (r) => r && `/rfps/${r}/plan`,
  // Every plan asks them, so they land on the list of RFPs, as the act refreshes.
  plan_set_kickoff_questions: () => "/rfps",
  // D-304: the reminder rests on Today, where its row is.
  expert_reminder_copy: () => "/today",
  library_place_change: () => "/content",
  fact_place_change: () => "/content/facts",
  fact_value_remove: () => "/content/facts",
  fact_request_decide: () => "/content/facts",
  fact_request_undo: () => "/content/facts",
  fact_dismiss_proposal: () => "/content/facts",
  fact_wording_undo: () => "/content/facts",
  proposal_save_choices: (r) => r && `/rfps/${r}/drafting/proposal`,
  proposal_summary_redraft: (r) => r && `/rfps/${r}/drafting/proposal`,
  proposal_letter_redraft: (r) => r && `/rfps/${r}/drafting/proposal`,
  draft_all: (r) => r && `/rfps/${r}/drafting`,
  // D-298: drafting a matrix's notes and editing one row's notes land on the matrix.
  matrix_notes_draft: (r) => r && `/rfps/${r}/drafting/matrix`,
  matrix_note_edit: (r) => r && `/rfps/${r}/drafting/matrix`,
  draft_all_stop: (r) => r && `/rfps/${r}/drafting`,
  // D-593 PR C: a suggested mark shows under its mark on the Draft row; nothing is marked.
  sheet_mark_suggest: (r) => r && `/rfps/${r}/drafting`,
  sheet_marks_suggest: (r) => r && `/rfps/${r}/drafting`,
  take_back_first_drafts: (r) => r && `/rfps/${r}/drafting`,
  put_back_first_drafts: (r) => r && `/rfps/${r}/drafting`,
  redraft_untouched_answers: (r) => r && `/rfps/${r}/drafting`,
  undo_redraft: (r) => r && `/rfps/${r}/drafting`,
  answer_reuse_last_time: (r) => r && `/rfps/${r}/drafting`,
  answer_run_checks: (r) => r && `/rfps/${r}/drafting`,
  requirement_unlink_same: (r) => r && `/rfps/${r}/drafting`,
  drafting_check_consistency: (r) => r && `/rfps/${r}/drafting`,
  drafting_notes_apply: (r) => r && `/rfps/${r}/drafting`,
  owner_assign_scope: (r) => r && `/rfps/${r}/drafting`,
  go_no_go_make: (r) => r && `/rfps/${r}/decision`,
  rfp_read_again: (r) => r && `/rfps/${r}/requirements`,
  gates_export: (r) => r && `/rfps/${r}/requirements`,
  rfp_read_file: (r) => r && `/rfps/${r}/package`,
  library_add_document: () => "/content",
  library_add_proposal: (_, i) => (typeof i?.buyer === "string" && typeof i?.sent_on === "string" && i.sent_on.trim() ? bidHref(`bid:${addedBidKey(i.buyer, i.sent_on.trim())}`, false) : "/content/inbox"),
  package_add_files: (r) => r && `/rfps/${r}/package`,
  library_upload_copy: () => "/content",
  rfp_upload_edited_copy: (r) => r && `/rfps/${r}/export`,
  intake_import_emails: () => "/intake",
  person_add_file: () => "/people",
  sme_file_add: (r) => r && `/rfps/${r}/review`,
  sme_statements_set: (r) => r && `/rfps/${r}/review`,
  requirement_read_coverage: (r) => r && `/rfps/${r}/requirements`,
  requirement_set_levels: (r) => r && `/rfps/${r}/requirements`,
  gate_make_one_choice_undo: (r) => r && `/rfps/${r}/requirements`,
  gate_record_suggested_undo: (r) => r && `/rfps/${r}/requirements`,
  answer_send_back: (r) => r && `/rfps/${r}/drafting`,
  buyer_questions_suggest: (r) => r && `/rfps/${r}/qa`,
  rfp_create: () => "/rfps",
  crm_match_decide: () => "/today",
  people_move_leaver_work: () => "/today",
  // Slice C: reading the files and an addendum land on Files and checks; the package and tier on Decision.
  package_inventory: (r) => r && `/rfps/${r}/package`,
  addendum_check: (r) => r && `/rfps/${r}/package`,
  decision_package_run: (r) => r && `/rfps/${r}/decision`,
  tier_recommend: (r) => r && `/rfps/${r}/decision`,
  // The status line shows on every RFP page; Files and checks says what reading is doing (its view's `reading`).
  chain_step_retry: (r) => r && `/rfps/${r}/package`,
  chain_step_dismiss: (r) => r && `/rfps/${r}/package`,
  intake_create: () => "/intake",
  intake_classify: () => "/intake",
  intake_classify_waiting: () => "/intake",
  intake_check_mailbox: () => "/intake",
  intake_add_to_rfp: (r) => r && `/rfps/${r}/package`,
  intake_convert: () => "/rfps",
  portal_watch_run: () => "/intake",
  person_add: () => "/people",
  area_create: () => "/people",
  area_set_cover: () => "/people",
  department_create: () => "/people",
  department_rename: () => "/people",
  department_archive: () => "/people",
  department_member_remove: () => "/people",
  department_send: (r) => r && `/rfps/${r}/requirements`,
  department_ask_move: () => "/people",
  department_ask_due: () => "/people",
  department_ask_take_back: () => "/people",
  department_reminder_copy: () => "/people",
  area_remove: () => "/people",
  // The CRM link is the RFP header's; its timeline records the new record.
  crm_create_record: (r) => r && `/rfps/${r}/timeline`,
  crm_sync: () => "/rfps",
  // The next sync adds it; Settings › CRM shows it waiting to be added.
  crm_record_release: () => "/settings/crm",
  // Slice C, Submit: Final QA's start and read on Final QA, the placements on the Checklist's matrix, the debrief on Debrief.
  final_qa_start: (r) => r && `/rfps/${r}/review/final-qa`,
  response_read_again: (r) => r && `/rfps/${r}/review/final-qa`,
  placements_suggest: (r) => r && `/rfps/${r}/submission`,
  // D-572: a receipt put back shows on the Checklist's Receipt card.
  submission_receipt_put_back: (r) => r && `/rfps/${r}/submission`,
  debrief_record: (r) => r && `/rfps/${r}/submission/debrief`,
  debrief_edit: (r) => r && `/rfps/${r}/submission/debrief`,
  debrief_mark_answer: (r) => r && `/rfps/${r}/submission/debrief`,
  debrief_read_notes: (r) => r && `/rfps/${r}/submission/debrief`,
  // Slice B: what waits in the Inbox lands there; the rest on the Library.
  library_entry_create: () => "/content",
  library_entry_keep_separate: () => "/content",
  library_replace_apply: () => "/content",
  library_cleanup_run: () => "/content",
  library_compare_edits: () => "/content/inbox",
  library_carry_confirm: () => "/content/inbox",
  library_carry_undo: () => "/content/inbox",
  library_view_save: () => "/content",
  library_view_assign: () => "/content",
  library_view_archive: () => "/content",
  library_repeated_edit_decide: () => "/content/inbox",
  library_fact_edits_decide: () => "/content/inbox",
  library_inbox_read: () => "/content/inbox",
  // D-215: a note for Ask is kept in Settings.
  ask_note_add: () => "/settings",
  feedback_send: () => "/feedback",
  ask_note_edit: () => "/settings",
  ask_note_remove: () => "/settings",
  // D-222: a file attached in Ask lands on the RFP's Exhibits view.
  exhibit_add_from_ask_file: (r) => r && `/rfps/${r}/exhibits`,
  exhibit_new_version_from_ask_file: (r) => r && `/rfps/${r}/exhibits`,
};

/**
 * Where a card's act lands: its own page from `LANDS_ON`; for an always-human card, the page the act is taken on (`ACT_PAGE`),
 * its ids filled from the card; else its first refresh path. An act Ask runs itself goes on a card too (a marked
 * conversation, an outside agent's request), and most of those refresh the whole RFP, which names no page: such a card
 * names the page the act is taken on, or the RFP page whose button takes it (`rfpPageTaking`).
 */
export function landsOnPath(def: ActionDef, input: Record<string, unknown> | null, rfp_id: string | null): string | null {
  return shownHref(landsOn(def, input, rfp_id), teamFeaturesOn());
}

function landsOn(def: ActionDef, input: Record<string, unknown> | null, rfp_id: string | null): string | null {
  const own = LANDS_ON[def.name];
  if (own) return own(rfp_id, input);
  const taken = (page: string | null | undefined) => (page ? fillRoute(page, { ...(input ?? {}), rfp_id }) : null);
  const page = confirmable(def) ? taken(ACT_PAGE[def.name]) : null;
  if (page) return page;
  let path: string | null;
  try {
    path = refreshOf(def, (input ?? {}) as z.output<z.ZodType>)[0] ?? null;
  } catch {
    return null;
  }
  return rfp_id && path === `/rfps/${rfp_id}` ? (taken(ACT_PAGE[def.name]) ?? taken(rfpPageTaking(def.name)) ?? path) : path;
}

/** The acts that name their own page (`LANDS_ON`), for the test that holds every card act to one. */
export const LANDS_ON_ACTS: readonly string[] = Object.keys(LANDS_ON);

/**
 * An act card as the Ask panel draws it: where it lands, its sentence, who
 * a press records as, its one button, and how it stands now: waiting, stale, decided or replaced.
 */
export interface CardView {
  id: string;
  /** The act's title, which names the card's one button. */
  title: string;
  /** What pressing it does, as the card was made. */
  says: string;
  undo: ActionDef["undo"];
  /** What stays once it runs, beside "Can't be undone"; null for an act Undo this turn reverses. */
  lasting: string | null;
  /** D-451: what the card says in place of "Cannot be undone" when a person can change the record again on its page. */
  changeable?: string | null;
  /** Where words in `says` came from when nobody at TSI wrote them, in the app's words ("an RFP's own files"). */
  source: string | null;
  decision: Card["decision"];
  /** Why this person can't press it now, in the app's words, ending with who can; null when they can. */
  held: string | null;
  /** The RFP and the page its act changes, by their names, for "Go to it"; null when no page shows it. */
  lands_on: { href: string; page: string; rfp: string | null } | null;
  /** Who a press records as: the person reading the card, by name (DESIGN: "Records as", above the button). */
  records_as: string;
  /** A decided card's one line (`DECIDED`), and whether its act ran and stands, for the check beside it. */
  decided: { line: string; ran: boolean } | null;
  /** Why a waiting card can't be pressed as it was made, ending with who can or what next; null when it can. Never red. */
  stale: string | null;
  /** Whether this person can make a fresh card in its place: its maker, when the act can be drawn now. */
  fresh: boolean;
  dismiss: boolean;
  /** The fresh card made in its place, which the panel draws here instead. */
  replaced_by: string | null;
  /**
   * An always-human card's own fields, empty, in the order the act asks for them, for the person to fill before
   * pressing (D-181 rule 12); null for an act card. An empty list when the press alone is the person's word.
   */
  person: CardPersonField[] | null;
  /**
   * The page's own form the card draws for the person's fields, with the props its page gives it, drawn as
   * things stand: the pursue decision's, a trust decision's or a gate's. Null for the generic fields.
   */
  form: { kind: PersonForm; props: Readonly<Record<string, unknown>>; rfp_id: string | null; actor_id: string } | null;
  /**
   * The records the card's act runs on, as its preview listed them, all checked, each one the person may uncheck; null when it
   * takes one. A press sends `name` with the records still checked, or, for a `leave_out` list, the ones unchecked.
   */
  items: { name: string; leave_out: boolean; label: string | null; list: Array<{ id: string; label: string }> } | null;
  /**
   * The fields whose words are the record, as Ask worded them, for the person to read beside `quotes` and
   * change before pressing; null when the card has none. A press sends a field the person changed.
   */
  wording: Array<{ name: string; label: string; kind: "line" | "words"; value: string; theirs: boolean; heading?: true }> | null;
  /** What the card says in place of a field it does not ask, such as the one place some words can go; empty when none. */
  told: string[];
  /** The words the wording came from, read from the record when the card was made; null when it has none. */
  quotes: SourceQuote[] | null;
}

/**
 * One of the person's own fields as an always-human card draws it, empty: its options and the app's suggestion where its page
 * shows one (drawn as things stand, never selected), and the choice it waits on when it's asked only `when` another is picked.
 */
export interface CardPersonField {
  name: string;
  label: string;
  kind: Exclude<PersonKind, "leave_out">;
  required: boolean;
  reasons: readonly string[];
  options: readonly PersonOption[];
  suggested: string | null;
  /** Picks the page counts as agreeing with the suggestion, such as a tier already assigned (`PersonOffer.agrees`). */
  agrees: readonly string[];
  when: PersonField["when"] | null;
}

type Listed = Array<{ id: string; label: string }>;

/** The records a preview listed for an act over several (`shows.items`), as the card stored it or the press drew it again. */
function itemsOf(preview: unknown): Listed | null {
  const items = ((preview as { shows?: { items?: unknown } } | null)?.shows as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(items)) return null;
  const listed = items.filter((i): i is { id: string; label: string } => !!i && typeof (i as { id?: unknown }).id === "string" && typeof (i as { label?: unknown }).label === "string");
  return listed.length ? listed.map(({ id, label }) => ({ id, label })) : null;
}

/** An always-human card's list, when its act takes several records the person may uncheck (`items`) or leave out (`leave_out`). */
function listOf(def: ActionDef, preview: unknown): CardView["items"] {
  const leaving = (def.person ?? []).find((f) => f.kind === "leave_out");
  const name = leaving?.name ?? def.items;
  const list = name ? itemsOf(preview) : null;
  return name && list ? { name, leave_out: !!leaving, label: leaving?.label ?? null, list } : null;
}

/** An always-human card's wording as Ask gave it: each field's value on the card's input. */
function wordingOf(def: ActionDef, input: Record<string, unknown> | null): NonNullable<CardView["wording"]> {
  // A field Ask left empty keeps what the record has (an entry's title), so the card doesn't draw it.
  return (def.wording ?? []).flatMap((f) => (typeof input?.[f.name] === "string" ? [{ name: f.name, label: f.label, kind: f.kind ?? "words", value: input[f.name] as string, theirs: !!def.messageOnly, ...(f.heading ? { heading: true as const } : {}) }] : []));
}

/** What a card says moved on when the words its wording came from changed since it was made. */
const WORDS_MOVED = "the words it came from";

/** The outside source a card's stored preview names, in the app's words, when it names a known one. */
function sourceOf(preview: unknown): string | null {
  const from = (preview as { from?: unknown } | null)?.from;
  return typeof from === "string" && Object.hasOwn(UNTRUSTED_SOURCES, from) ? UNTRUSTED_SOURCES[from as UntrustedSource].says : null;
}

/**
 * Whether a waiting card still reads as it was made: the preview drawn again for this reader, as a
 * press draws it. A card whose records moved on says so, and its maker can make a fresh one; an act
 * that can't be drawn now says why in its own sentence, and nobody can. The sentence is the one a
 * press on it would refuse with, so the card says the same before and after a press.
 */
async function staleOf(db: Db, principal: Principal, card: Card, def: ActionDef, mine: boolean): Promise<{ stale: string | null; fresh: boolean; drawn: ActionPreview | null }> {
  if (!def.preview) return { stale: null, fresh: false, drawn: null };
  const checked = checkAction(def, principal, card.action_input ?? {}, db, contextInput(def));
  if (!checked.ok) return { stale: checked.code === "invalid_input" ? refusal("card_bad_input").message : checked.message, fresh: false, drawn: null };
  const now = await def.preview(checked.input, { db, principal });
  if (isActionRefusal(now)) return { stale: now.message, fresh: false, drawn: null };
  if (!sameVersions(card.versions_read, now.versions)) return { stale: movedOnFor(db, card, mine, movedOn(card.versions_read, now.versions)).message, fresh: mine, drawn: null };
  if (def.wording && confirmable(def) && !sameWording(db, card, now)) return { stale: movedOnFor(db, card, mine, WORDS_MOVED).message, fresh: mine, drawn: null };
  return { stale: null, fresh: false, drawn: now };
}

/**
 * An always-human card's own fields, empty, as the records stand now (`offers`); a field the preview leaves off isn't drawn.
 * A field filled from the card's source suggests its name (`from`).
 */
function personOf(def: ActionDef, offers: ActionPreview["offers"], from: string | null = null): CardPersonField[] {
  return (def.person ?? []).flatMap((f): CardPersonField[] => {
    if (f.kind === "leave_out" || offers?.[f.name]?.asked === false) return [];
    const offer: PersonOffer | undefined = offers?.[f.name];
    const suggested = f.fromSource ? from : (offer?.suggested ?? null);
    return [{ name: f.name, label: f.label, kind: f.kind ?? "words", required: !!f.required, reasons: f.reasons ?? [], options: optionsOf(f, offers) ?? [], suggested, agrees: offer?.agrees ?? [], when: f.when ?? null }];
  });
}

/** What a card says in place of the fields its preview does not ask. */
function toldOf(def: ActionDef, drawn: ActionPreview | null | undefined): string[] {
  const offers = drawn?.offers;
  return [
    ...(def.person ?? []).flatMap((f) => {
      const offer = offers?.[f.name];
      return offer?.asked === false && offer.told ? [offer.told] : [];
    }),
    ...(drawn?.told ?? []),
  ];
}

/**
 * The name of what a card's wording came from, for a field the person fills with where a value comes from (2c, review
 * addition 3): the first source's name and place. Never Ask's text, and nothing for the person's own message: their own
 * name says nothing about where the value comes from, which only they can say (design review).
 */
function sourceName(quotes: readonly SourceQuote[]): string | null {
  const q = quotes[0];
  if (!q) return null;
  if (q.ref.source_object_type === "other" && q.ref.locator_value === MESSAGE) return null;
  return q.detail && q.detail !== "Library" ? `${q.label}, ${q.detail}` : q.label;
}

/**
 * The act cards the given turns made, by id, for the person reading them: the panel draws each one
 * under the turn that made it. A card's turn is its batch, so a card from any other turn is never
 * read here. The press still checks everything again; `held` and `stale` only spare a button that
 * would refuse. A waiting card's preview is drawn again here (reads only), so a stale card says so
 * before anyone presses it. `pageTitle` names a page by its view (`lib/ask/views`).
 */
export async function cardViews(
  db: Db,
  principal: Principal,
  turn_ids: readonly string[],
  lookup: (name: string) => ActionDef | undefined = byName,
  pageTitle: (path: string) => string | null = () => null,
): Promise<Record<string, CardView>> {
  if (!turn_ids.length) return {};
  const rows = db
    .select()
    .from(proposed_changes)
    .where(and(inArray(proposed_changes.batch_id, [...turn_ids]), isNotNull(proposed_changes.action)))
    .all() as Card[];
  if (!rows.length) return {};
  const rfp_ids = [...new Set(rows.flatMap((r) => (r.rfp_id ? [r.rfp_id] : [])))];
  const rfps = new Map(
    (rfp_ids.length
      ? db
          .select({ rfp_id: rfp_opportunities.rfp_id, lifecycle_state: rfp_opportunities.lifecycle_state, rfp_name: rfp_opportunities.rfp_name, issuer_name: rfp_opportunities.issuer_name, solicitation_number: rfp_opportunities.solicitation_number })
          .from(rfp_opportunities)
          .where(inArray(rfp_opportunities.rfp_id, rfp_ids))
          .all()
      : []
    ).map((r) => [r.rfp_id, r] as const),
  );
  // Each decided card's last decision: the act's sentence as spoken, what it wrote, and why a card closed.
  const decidedIds = rows.filter((r) => r.decision !== "pending").map((r) => r.proposed_change_id);
  const lastDecision = new Map<string, { actor_id: string; metadata: Record<string, unknown> }>();
  if (decidedIds.length)
    for (const e of db
      .select({ id: workflow_events.related_object_id, actor_id: workflow_events.actor_id, metadata: workflow_events.metadata })
      .from(workflow_events)
      .where(and(eq(workflow_events.related_object_type, "proposed_change"), inArray(workflow_events.related_object_id, decidedIds), inArray(workflow_events.event_type, ["proposed_change.accepted", "proposed_change.rejected"])))
      .orderBy(desc(workflow_events.sequence))
      .all())
      if (e.id && !lastDecision.has(e.id)) lastDecision.set(e.id, { actor_id: e.actor_id, metadata: (e.metadata ?? {}) as Record<string, unknown> });
  // Who took back each event Undo this turn reversed on these turns.
  const undoneBy = new Map<string, string>();
  for (const e of db.select({ actor_id: workflow_events.actor_id, metadata: workflow_events.metadata }).from(workflow_events).where(inArray(sql`json_extract(${workflow_events.metadata}, '$.undoes_turn')`, [...turn_ids])).all()) {
    const reverses = (e.metadata as Record<string, unknown> | null)?.reverses;
    if (typeof reverses === "string") undoneBy.set(reverses, e.actor_id);
  }
  const name = (actor_id: string | null | undefined) => deciderOf(db, actor_id);
  const records_as = nameOf(db, principal.actor_id, "you");
  const writes = mayEdit(principal.role);

  const out: Record<string, CardView> = {};
  for (const row of rows) {
    const def = lookup(row.action);
    const mine = row.created_by === principal.actor_id;
    const rfp = row.rfp_id ? rfps.get(row.rfp_id) : undefined;
    const waiting = row.decision === "pending";
    const held = !waiting
      ? null
      : ((!def || !onCard(def)
          ? refusal("card_uncardable")
          : !askActsOn()
            ? refusal("ask_acts_off")
            : !writes
              ? refusal("role_writer")
              : !mayRun(def.who, principal.role)
                ? refusal("role_super_admin")
                : !mine
                  ? refusal("card_not_mine", { owner: makerOf(db, row.created_by) })
                  : rfp && isClosed(rfp.lifecycle_state) && !def.closedOk
                    ? closedRefusal(rfp.lifecycle_state)
                    : null
        )?.message ?? null);
    const now = waiting && !held && def ? await staleOf(db, principal, row, def, mine) : null;
    // The fields and the page's form are drawn from the preview as things stand, so a choice offers what the record offers now.
    const drawn = now?.drawn ?? null;

    const last = lastDecision.get(row.proposed_change_id);
    const replaced_by = row.decision === "rejected" && typeof last?.metadata.replaced_by === "string" ? last.metadata.replaced_by : null;
    let decided: CardView["decided"] = null;
    if (row.decision === "accepted") {
      const said = typeof last?.metadata.said === "string" && last.metadata.said ? last.metadata.said : "Done.";
      const wrote = Array.isArray(last?.metadata.wrote) ? (last.metadata.wrote as unknown[]).filter((id): id is string => typeof id === "string") : [];
      const undoer = wrote.map((id) => undoneBy.get(id)).find((a) => !!a);
      decided = undoer
        ? { line: DECIDED.undone(said, name(row.decided_by), name(undoer)), ran: false }
        : { line: def?.pressRecordsNothing?.(row.action_input ?? {}) ? ended(said) : DECIDED.accepted(said, name(row.decided_by)), ran: true };
    } else if (row.decision === "rejected" && !replaced_by) {
      decided = { line: typeof last?.metadata.undoes_turn === "string" ? DECIDED.left(name(last.actor_id)) : DECIDED.dismissed(name(row.decided_by)), ran: false };
    }

    const path = def ? landsOnPath(def, row.action_input, row.rfp_id) : null;
    // Settings' own page is titled by its first tab, Team; a card says where the person goes, which is Settings.
    const page = path ? (path.split(/[?#]/)[0] === "/settings" ? "Settings" : pageTitle(path)) : null;
    out[row.proposed_change_id] = {
      id: row.proposed_change_id,
      title: def?.title ?? "Make this change",
      says: row.preview?.says ?? row.proposed_text,
      undo: def?.undo ?? "none",
      lasting: def?.undo === "none" ? (def.lasting ?? null) : null,
      changeable: def?.changeable ?? null,
      source: sourceOf(row.preview),
      decision: row.decision,
      held,
      // The RFP is named when the page is one of its own; a library or registry act lands outside it.
      lands_on: path && page ? { href: path, page, rfp: rfp && path.startsWith(`/rfps/${rfp.rfp_id}`) ? rfpShortName(rfp) : null } : null,
      records_as,
      decided,
      stale: now?.stale ?? null,
      fresh: !!now?.fresh,
      // Leaving a card needs what a press needs, short of an open RFP and a card that still reads as made.
      dismiss: waiting && !!def && onCard(def) && askActsOn() && mayRun(def.who, principal.role) && mine,
      replaced_by,
      person: def && confirmable(def) ? personOf(def, drawn?.offers, def.wording ? sourceName(storedWording(row.preview).quotes) : null) : null,
      form: def && confirmable(def) && def.form && drawn?.form ? { kind: def.form, props: drawn.form, rfp_id: row.rfp_id, actor_id: principal.actor_id } : null,
      items: def && confirmable(def) ? listOf(def, row.preview) : null,
      wording: def && confirmable(def) && def.wording ? wordingOf(def, row.action_input) : null,
      quotes: def && confirmable(def) && def.wording ? storedWording(row.preview).quotes : null,
      told: def && confirmable(def) ? toldOf(def, drawn) : [],
    };
  }
  return out;
}
