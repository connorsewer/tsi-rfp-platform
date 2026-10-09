import { JsonToSseTransformStream, UI_MESSAGE_STREAM_HEADERS, type UIMessageChunk } from "ai";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { Principal } from "@/lib/actions/principal";
import { refuse } from "@/lib/actions/refusal";
import { askOn } from "@/lib/ask/flag";
import { citedIds, sourcesFor } from "@/lib/ask/sources";
import { spendOf, turnSpend } from "@/lib/ask/spend";
import { conversationsFor, loadConversation, openConversation, scrub } from "@/lib/ask/store";
import { startAskTurn, stopTurn } from "@/lib/ask/turn";
import { getDb } from "@/lib/domain/db";
import { currentMe } from "@/lib/shell/me";
import { clipAtWord } from "@/lib/text/clip";

export const dynamic = "force-dynamic";

/**
 * WO-ask step 1 item 1. Ask's one endpoint. Anyone signed in may ask, viewers included (read-only
 * Ask on their $5, D-182); every turn runs as them, `via: "ask"`.
 *
 * - POST starts a turn. The panel sends only the new message and where the person is; the server
 *   loads the history. The answer streams back, with a comment every 30 seconds so Railway's proxy
 *   keeps an idle stream open. The response names the conversation and the turn.
 * - GET reads the person's conversations and their AI spend this week, or one conversation with its
 *   turns, parts, what each turn spent and what its citations stand for now: how the panel comes
 *   back to a turn after a reload, by its id, from what was saved at each step.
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
});

const Ask = z.object({
  conversation_id: z.string().max(100).optional(),
  message: z.string().trim().min(1).max(8_000),
  context: Context,
  replaces_turn_id: z.string().max(200).nullish(),
});

const KEEPALIVE_MS = 30_000;

async function asker(): Promise<Principal | null> {
  const me = await currentMe();
  return me ? { person_id: me.personId, actor_id: me.actorId, role: me.role, via: "ask", correlation_id: `ask.${me.actorId}` } : null;
}

const off = () => NextResponse.json(refuse("not_allowed", "Ask isn't on here."), { status: 404 });
const signedOut = () => NextResponse.json(refuse("not_allowed", "Sign in again to use Ask."), { status: 401 });

export async function POST(request: NextRequest) {
  if (!askOn()) return off();
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return NextResponse.json(refuse("invalid_input", "Send the message as JSON."), { status: 415 });
  const body = Ask.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json(refuse("invalid_input", "A message says what it asks and which page it was sent from."), { status: 400 });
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

  const started = await startAskTurn(db, principal, { conversation_id, message: body.data.message, context: body.data.context, replaces_turn_id: body.data.replaces_turn_id });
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
  const id = request.nextUrl.searchParams.get("conversation");
  const spend = await spendOf(db, principal.actor_id);
  if (!id) return NextResponse.json({ ok: true, role: principal.role, spend, conversations: conversationsFor(db, principal) });
  const loaded = loadConversation(db, principal, id);
  if (!loaded) return NextResponse.json(refuse("not_allowed", "That conversation can't be found."), { status: 404 });
  const spent = turnSpend(
    db,
    loaded.turns.map((t) => t.turn_id),
  );
  return NextResponse.json({
    ok: true,
    role: principal.role,
    spend,
    conversation: loaded.conversation,
    turns: loaded.turns.map((t) => ({ ...t, spent_usd: spent.get(t.turn_id) ?? 0 })),
    sources: sourcesFor(db, citedIds(loaded.turns)),
  });
}

export async function DELETE(request: NextRequest) {
  if (!askOn()) return off();
  const principal = await asker();
  if (!principal) return signedOut();
  const turn = request.nextUrl.searchParams.get("turn");
  if (!turn) return NextResponse.json(refuse("invalid_input", "Name the turn to stop."), { status: 400 });
  return NextResponse.json({ ok: true, stopped: stopTurn(getDb(), principal, turn) });
}

/**
 * The turn's stream as server-sent events, with a comment every 30 seconds while it runs. It ends
 * once the turn's end is saved, so the panel reads the turn back finished.
 */
function withKeepalive(stream: ReadableStream<UIMessageChunk>, turnEnded: Promise<unknown>): ReadableStream<Uint8Array> {
  const events = stream.pipeThrough(new JsonToSseTransformStream()).getReader();
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      timer = setInterval(() => controller.enqueue(encoder.encode(": keepalive\n\n")), KEEPALIVE_MS);
    },
    async pull(controller) {
      const { done, value } = await events.read();
      if (!done) return controller.enqueue(encoder.encode(value));
      await turnEnded.catch(() => undefined);
      clearInterval(timer);
      controller.close();
    },
    cancel(reason) {
      clearInterval(timer);
      // The person left the page; the turn runs on and is saved as it goes.
      void events.cancel(reason);
    },
  });
}
