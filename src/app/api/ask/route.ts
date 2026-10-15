import { UI_MESSAGE_STREAM_HEADERS } from "ai";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { cardViews, type CardView } from "@/lib/actions/cards";
import type { Principal } from "@/lib/actions/principal";
import { refusal } from "@/lib/actions/refusals";
import { mayAct } from "@/lib/ask/acts";
import { turnChanges } from "@/lib/ask/changes";
import { ASK_FILE_LIMITS } from "@/lib/ask/files";
import { askOn } from "@/lib/ask/flag";
import { ITEM_KINDS, MAX_ITEMS } from "@/lib/ask/items";
import { withKeepalive } from "@/lib/ask/keepalive";
import { MAX_MENTIONS } from "@/lib/ask/mentions";
import { citedIds, sourcesFor } from "@/lib/ask/sources";
import { sharedFor, sharedRead } from "@/lib/ask/shared";
import { spendOf, turnSpend } from "@/lib/ask/spend";
import { rfpNameOf } from "@/lib/ask/conversations";
import { conversationsFor, isMarked, loadConversation, loadTurn, openConversation, readFromOutside, scrub } from "@/lib/ask/store";
import { startAskTurn, stopTurn } from "@/lib/ask/turn";
import { flagViews, type TurnFlag } from "@/lib/ask/turn-flags";
import { failedWrote, undoViews, type TurnUndo } from "@/lib/ask/undo";
import { readWords } from "@/lib/ask/untrusted";
import { viewAt } from "@/lib/ask/views";
import { getDb, type Db } from "@/lib/domain/db";
import type { ChangeRow } from "@/lib/export/changes-view";
import { currentMe } from "@/lib/shell/me";
import { clipAtWord } from "@/lib/text/clip";

export const dynamic = "force-dynamic";

/**
 * Ask's one endpoint. Anyone signed in may ask, viewers included (read-only
 * Ask on their $5, D-182); every turn runs as them, `via: "ask"`.
 *
 * - POST starts a turn. The panel sends only the new message and where the person is; the server
 *   loads the history. The answer streams back, with a comment every 30 seconds so Railway's proxy
 *   keeps an idle stream open. The response names the conversation and the turn.
 * - GET reads the person's conversations and their AI spend this week; or one conversation with its
 *   turns, parts, what each turn spent, what its citations stand for now, the cards its turns made,
 *   the answer words they proposed, and what Undo this turn can still take back, all of them or the last `limit` before
 *   the turn `before`; or one turn by its id (`turn`), which is how the panel comes back to a running
 *   turn after a reload or a dropped stream, from what was saved at each step. A conversation a
 *   teammate shared reads read only (`sharedRead`); `turn` stays the owner's.
 * - DELETE stops a running turn (Esc).
 *
 * Everything is off unless Ask is on (`askOn`).
 */

const Context = z.object({
  path: z.string().startsWith("/").max(500),
  title: z.string().max(200).nullish(),
  rfp_id: z.string().max(100).nullish(),
  selection: z.string().max(8_000).nullish(),
  question_ids: z.array(z.string().max(100)).max(200).optional(),
  // The workflow run from the "/" menu, by its slash; the turn checks it's offered here and the message is its words.
  workflow: z.string().max(40).nullish(),
  // Records pinned with "Add to Ask", by kind and id; the turn reads each through its page's view as the person.
  items: z.array(z.object({ kind: z.enum(ITEM_KINDS), id: z.string().min(1).max(100), rfp_id: z.string().max(100).nullish() })).max(MAX_ITEMS).optional(),
});

const Ask = z.object({
  conversation_id: z.string().max(100).optional(),
  message: z.string().trim().min(1).max(8_000),
  context: Context,
  replaces_turn_id: z.string().max(200).nullish(),
  // The people picked from the "@" menu, by id; each resolves on People, and anything else is dropped.
  mentions: z.array(z.object({ person_id: z.string().max(100) })).max(MAX_MENTIONS).optional(),
  // D-218: files attached in Ask (`POST /api/ask/files`), by id; only the person's own ride on the message.
  files: z.array(z.string().max(100)).max(ASK_FILE_LIMITS.message).optional(),
});

/** The most turns one read of a conversation returns when it asks for a window. */
const MAX_TURNS = 100;
const Limit = z.coerce.number().int().min(1).max(MAX_TURNS).optional();

async function asker(): Promise<Principal | null> {
  const me = await currentMe();
  return me ? { person_id: me.personId, actor_id: me.actorId, role: me.role, via: "ask", correlation_id: `ask.${me.actorId}` } : null;
}

/** A page by its view's title, for the page a card lands on. */
const pageTitle = (path: string) => viewAt(path)?.view.title ?? null;

/**
 * What these turns did: the act cards they made, the answer words they proposed,
 * where each turn's changes stand for Undo this turn, the person's own "This was wrong" flags, and, when the conversation read text
 * from outside TSI, what it read: a marked conversation's cards say so.
 */
async function actsOf(
  db: Db,
  principal: Principal,
  conversation_id: string,
  turn_ids: string[],
): Promise<{ cards: Record<string, CardView>; changes: Record<string, ChangeRow[]>; read_from: string | null; undo: Record<string, TurnUndo>; flags: Record<string, TurnFlag> }> {
  const cards = await cardViews(db, principal, turn_ids, undefined, pageTitle);
  const read_from = Object.keys(cards).length && isMarked(db, conversation_id) ? readWords(readFromOutside(db, principal, conversation_id)) || null : null;
  return { cards, changes: turnChanges(db, turn_ids), read_from, undo: undoViews(db, principal, turn_ids), flags: flagViews(db, principal, turn_ids) };
}

/** What each failed turn left behind, so the sentence under it says what is true. */
function wroteOf(db: Db, principal: Principal, turns: ReadonlyArray<{ turn_id: string; status: string }>): Record<string, { wrote: ReturnType<typeof failedWrote>[string] }> {
  const failed = turns.filter((t) => t.status === "failed").map((t) => t.turn_id);
  return Object.fromEntries(Object.entries(failedWrote(db, principal, failed)).map(([turn, wrote]) => [turn, { wrote }]));
}

const off = () => NextResponse.json(refusal("ask_off"), { status: 404 });
const signedOut = () => NextResponse.json(refusal("signed_out"), { status: 401 });

export async function POST(request: NextRequest) {
  if (!askOn()) return off();
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return NextResponse.json(refusal("as_json", { what: "message" }), { status: 415 });
  const body = Ask.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json(refusal("request_shape", { says: "A message says what it asks and which page it was sent from." }), { status: 400 });
  const principal = await asker();
  if (!principal) return signedOut();

  const db = getDb();
  let conversation_id = body.data.conversation_id;
  if (!conversation_id) {
    const rfp_id = body.data.context.rfp_id ?? null;
    const opened = openConversation(db, principal, { scope: rfp_id ? "rfp" : "across", rfp_id, title: clipAtWord(scrub(body.data.message).replace(/\s+/g, " "), 80) });
    if (!opened.ok) return NextResponse.json(opened, { status: 400 });
    conversation_id = opened.conversation.conversation_id;
  }

  const started = await startAskTurn(db, principal, { conversation_id, message: body.data.message, context: body.data.context, replaces_turn_id: body.data.replaces_turn_id, mentions: body.data.mentions, files: body.data.files });
  if (!started.ok) return NextResponse.json(started, { status: started.code === "busy" ? 409 : started.code === "not_allowed" ? 403 : 400 });

  return new Response(withKeepalive(started.stream, started.done), {
    headers: { ...UI_MESSAGE_STREAM_HEADERS, "x-ask-conversation": conversation_id, "x-ask-turn": started.turn_id },
  });
}

export async function GET(request: NextRequest) {
  if (!askOn()) return off();
  const principal = await asker();
  if (!principal) return signedOut();
  const db = getDb();
  const query = request.nextUrl.searchParams;
  const id = query.get("conversation");
  const turn_id = query.get("turn");
  const spend = await spendOf(db, principal.actor_id);
  if (turn_id) {
    const turn = loadTurn(db, principal, turn_id);
    if (!turn) return NextResponse.json(refusal("turn_missing"), { status: 404 });
    return NextResponse.json({
      ok: true,
      role: principal.role,
      spend,
      turn: { ...turn, spent_usd: turnSpend(db, [turn.turn_id]).get(turn.turn_id) ?? 0, ...wroteOf(db, principal, [turn])[turn.turn_id] },
      sources: sourcesFor(db, citedIds([turn])),
      ...(await actsOf(db, principal, turn.conversation_id, [turn.turn_id])),
    });
  }
  // Whether Ask may make changes for this person, so the panel says what it can do.
  const acts = mayAct(principal);
  if (!id) return NextResponse.json({ ok: true, role: principal.role, acts, spend, conversations: conversationsFor(db, principal) });
  const limit = Limit.safeParse(query.get("limit") ?? undefined);
  if (!limit.success) return NextResponse.json(refusal("request_shape", { says: `A limit is a number of turns from 1 to ${MAX_TURNS}.` }), { status: 400 });
  const loaded = loadConversation(db, principal, id, { before: query.get("before"), limit: limit.data });
  // D-190: a teammate's conversation they shared reads read only, if this person could see everything it read.
  const shared = loaded ? null : sharedFor(db, principal, id);
  if (shared) return NextResponse.json({ ok: true, role: principal.role, acts: false, spend, ...sharedRead(db, principal, shared, { before: query.get("before"), limit: limit.data }) });
  // A conversation that isn't this person's, or a wrong link, says so, with what the panel says around it (their role, what Ask may do, their allowance, their conversations).
  if (!loaded) return NextResponse.json({ ...refusal("conversation_missing"), missing: true, role: principal.role, acts, spend, conversations: conversationsFor(db, principal) }, { status: 404 });
  const spent = turnSpend(
    db,
    loaded.turns.map((t) => t.turn_id),
  );
  const wrote = wroteOf(db, principal, loaded.turns);
  return NextResponse.json({
    ok: true,
    role: principal.role,
    acts,
    spend,
    conversation: { ...loaded.conversation, rfp_name: rfpNameOf(db, loaded.conversation.rfp_id) },
    turns: loaded.turns.map((t) => ({ ...t, spent_usd: spent.get(t.turn_id) ?? 0, ...wrote[t.turn_id] })),
    earlier: loaded.earlier,
    sources: sourcesFor(db, citedIds(loaded.turns)),
    ...(await actsOf(
      db,
      principal,
      id,
      loaded.turns.map((t) => t.turn_id),
    )),
  });
}

export async function DELETE(request: NextRequest) {
  if (!askOn()) return off();
  const principal = await asker();
  if (!principal) return signedOut();
  const turn = request.nextUrl.searchParams.get("turn");
  if (!turn) return NextResponse.json(refusal("request_shape", { says: "Name the turn to stop." }), { status: 400 });
  return NextResponse.json({ ok: true, stopped: stopTurn(getDb(), principal, turn) });
}
