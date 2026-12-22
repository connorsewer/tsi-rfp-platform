"use client";

import { parseJsonEventStream, readUIMessageStream, uiMessageChunkSchema, type UIMessage, type UIMessageChunk } from "ai";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CardView } from "@/lib/actions/cards";
import type { ActionRefusalCode } from "@/lib/actions/refusal";
import type { ASK_TURN_STATUS } from "@/lib/domain/enums";
import { FILES_PART } from "@/lib/ask/file-part";
import { METER_PART, type Meter } from "@/lib/ask/meter";
import type { Source } from "@/lib/ask/sources";
import type { MySpend } from "@/lib/ask/spend";
import type { TurnContext } from "@/lib/ask/turn";
import type { TurnFlag } from "@/lib/ask/flag-shape";
import type { FailedWrote, Kept, TurnUndo } from "@/lib/ask/undo";
import type { ChangeRow } from "@/lib/export/changes-view";
import type { TouchedFact } from "@/lib/facts/fact-home";
import type { Outgoing, ShownFile } from "./attach";
import { savedConversation, type Pin } from "./open-ask";
import type { TouchedEntry } from "@/lib/library/change-home";

/**
 * One conversation: the saved turns plus the one streaming now. The history lives on the server, so the panel
 * sends only the new message and reads the saved turn back after. Uses `readUIMessageStream`, not `useChat`, which
 * wants to own the history; stream changes land once a frame.
 */

export type Part = UIMessage["parts"][number];
export type TurnStatus = (typeof ASK_TURN_STATUS)[number];

export interface ShownTurn {
  turn_id: string;
  /** Kept when the saved copy replaces the streamed one, so it stays one item on screen. */
  key?: string;
  status: TurnStatus;
  note: string | null;
  started_at: string;
  finished_at: string | null;
  spent_usd: number;
  replaces_turn_id: string | null;
  retries: number;
  wrote: FailedWrote | null;
  question: string;
  context: TurnContext | null;
  /** As they read when sent; null until the server's copy is read. */
  pinned?: Pinned[] | null;
  /** D-218. */
  files?: ShownFile[];
  parts: Part[];
  /** Streaming now: citations aren't checked yet, so none are drawn. */
  live: boolean;
  waiting?: string;
}

export interface Pinned {
  kind: Pin["kind"];
  label: string | null;
}

export interface ConversationRow {
  conversation_id: string;
  title: string | null;
  scope: string;
  rfp_id: string | null;
  marked_at: string | null;
  updated_at: string;
  /** A teammate's shared copy carries none of them. */
  pinned_at?: string | null;
  shared_at?: string | null;
  rfp_name?: string | null;
}

interface SavedTurn {
  turn_id: string;
  status: TurnStatus;
  note: string | null;
  started_at: string;
  finished_at: string | null;
  replaces_turn_id: string | null;
  retries?: number;
  wrote?: FailedWrote;
  /** None in a teammate's shared conversation: what it spent is the owner's. */
  spent_usd?: number;
  parts: Array<{ role: "user" | "assistant"; part: Part }>;
  waiting?: string;
}

export interface AskSnapshot {
  conversation: ConversationRow | null;
  turns: ShownTurn[];
  sources: Record<string, Source>;
  role: string | null;
  acts: boolean;
  spend: MySpend | null;
  conversations: ConversationRow[];
  /** "reconnecting" while a turn runs that this panel isn't reading the stream of. */
  link: "idle" | "streaming" | "reconnecting";
  pause_usd: number | null;
  earlier: boolean;
  cards: Record<string, CardView>;
  changes: Record<string, ChangeRow[]>;
  read_from: string | null;
  undo: Record<string, TurnUndo>;
  flags: Record<string, TurnFlag>;
  missing: string | null;
  /** D-190: who shared it; null for the person's own. */
  shared: { by: string } | null;
}

export type FlagResult = { ok: boolean; message: string };

export const NO_LONGER_SHARED = "This conversation is no longer shared.";

/** "running" when the stream dropped and the turn runs on. */
export type Sent = { ok: true; status: TurnStatus } | { ok: false; message: string };

/** With the refusal's code, so the card can tell a form error from a card that can't be pressed now. */
/** `link` is for the card's maker alone: shown once, in the card, never kept anywhere else. */
export type Pressed = { ok: boolean; message: string; code?: string; link?: PressedLink; links?: PressedLinks; download?: { path: string; name: string }; copy?: string };
export type PressedLink = { path: string; expires_at: string | null; emailed_to: string | null };
export type PressedLinks = Array<{ path: string; label: string | null }>;

/** Refusals a different press could pass, shown as a form error with the button kept. */
export const FORM_CODES: ReadonlySet<string> = new Set(["invalid_input", "blocked_claim"] satisfies ActionRefusalCode[]);

export type Decided = { ok: boolean; message: string; touched?: TouchedEntry[]; facts?: TouchedFact[] };

export type Undid = { ok: boolean; message: string; reversed: string[]; kept: Kept[] };

const ENDPOINT = "/api/ask";
const POLL_MS = 2_000;
export const PAGE_TURNS = 20;

function shown(t: SavedTurn): ShownTurn {
  const mine = t.parts.filter((p) => p.role === "user").map((p) => p.part);
  const text = mine.find((p) => p.type === "text");
  const context = mine.find((p) => p.type === "data-context") as { data?: TurnContext } | undefined;
  const items = mine.find((p) => p.type === "data-items") as { data?: { items?: Array<{ kind: Pin["kind"]; label?: string | null }> } } | undefined;
  const files = mine.find((p) => p.type === FILES_PART) as { data?: { files?: Array<{ name: { text: string } | null; type: string; size_bytes: number }> } } | undefined;
  return {
    turn_id: t.turn_id,
    status: t.status,
    note: t.note,
    started_at: t.started_at,
    finished_at: t.finished_at,
    spent_usd: t.spent_usd ?? 0,
    replaces_turn_id: t.replaces_turn_id,
    retries: t.retries ?? 0,
    wrote: t.wrote ?? null,
    question: text && "text" in text ? text.text : "",
    context: context?.data ?? null,
    pinned: items?.data?.items?.map((i) => ({ kind: i.kind, label: i.label ?? null })) ?? [],
    files: files?.data?.files?.map((f) => ({ name: f.name?.text || "a file", type: f.type, size_bytes: f.size_bytes })) ?? [],
    parts: t.parts.filter((p) => p.role === "assistant").map((p) => p.part),
    live: false,
    ...(t.waiting ? { waiting: t.waiting } : {}),
  };
}

async function readJson<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** A line that doesn't parse is skipped, never drawn. The meter goes to `onMeter`, never into the message. */
function chunks(body: ReadableStream<Uint8Array>, onMeter: (m: Meter) => void): ReadableStream<UIMessageChunk> {
  return parseJsonEventStream({ stream: body, schema: uiMessageChunkSchema }).pipeThrough(
    new TransformStream({
      transform(result, controller) {
        if (!result.success) return;
        const chunk = result.value as UIMessageChunk;
        if (chunk.type !== METER_PART) return controller.enqueue(chunk);
        const m = (chunk as { data?: Partial<Meter> }).data;
        if (typeof m?.spent_usd === "number" && typeof m.pause_usd === "number") onMeter({ spent_usd: m.spent_usd, pause_usd: m.pause_usd });
      },
    }),
  );
}

/** Gathers a stream's changes into one update a frame, latest wins; `flush` applies what waits as the stream ends. */
export function perFrame<T extends object>(
  apply: (patch: T) => void,
  frame: (run: () => void) => number = (run) => window.requestAnimationFrame(run),
  cancel: (handle: number) => void = (handle) => window.cancelAnimationFrame(handle),
): { push: (patch: T) => void; flush: () => void } {
  let waiting: T | null = null;
  let handle: number | null = null;
  const flush = () => {
    if (handle !== null) cancel(handle);
    handle = null;
    const patch = waiting;
    waiting = null;
    if (patch) apply(patch);
  };
  return {
    push(patch) {
      waiting = { ...waiting, ...patch };
      handle ??= frame(flush);
    },
    flush,
  };
}

const EMPTY: AskSnapshot = { conversation: null, turns: [], sources: {}, role: null, acts: false, spend: null, conversations: [], link: "idle", pause_usd: null, earlier: false, cards: {}, changes: {}, read_from: null, undo: {}, flags: {}, missing: null, shared: null };

type Cards = { cards?: Record<string, CardView>; changes?: Record<string, ChangeRow[]>; read_from?: string | null; undo?: Record<string, TurnUndo>; flags?: Record<string, TurnFlag> };

/** The same object when nothing changed. */
function over<T>(kept: Record<string, T>, fresh: Record<string, T> | undefined): Record<string, T> {
  const changed = Object.entries(fresh ?? {}).filter(([id, v]) => JSON.stringify(kept[id]) !== JSON.stringify(v));
  return changed.length ? { ...kept, ...Object.fromEntries(changed) } : kept;
}

/** Keeps the same objects when nothing changed, so turns don't draw again on each poll. */
export function withActs(s: Pick<AskSnapshot, "cards" | "changes" | "read_from" | "undo" | "flags">, body: Cards): Pick<AskSnapshot, "cards" | "changes" | "read_from" | "undo" | "flags"> {
  return { cards: over(s.cards, body.cards), changes: over(s.changes, body.changes), read_from: body.read_from ?? s.read_from, undo: over(s.undo, body.undo), flags: over(s.flags, body.flags) };
}

/** The streaming turn is kept as it streams; the saved copy replaces it once the stream ends. */
export function mergeLatest(turns: readonly ShownTurn[], saved: ShownTurn[], streaming: string | null): { turns: ShownTurn[]; kept: boolean } {
  const at = saved.length ? turns.findIndex((t) => t.turn_id === saved[0].turn_id) : -1;
  const older = at > 0 ? turns.slice(0, at).filter((t) => !t.live) : [];
  const live = turns.find((t) => t.live && t.turn_id === streaming);
  const keys = new Map(turns.map((t) => [t.turn_id, t.key]));
  const keyed = saved.map((t) => (keys.get(t.turn_id) ? { ...t, key: keys.get(t.turn_id) } : t));
  const read = live ? [...keyed.filter((t) => t.turn_id !== live.turn_id), live] : keyed;
  return { turns: [...older, ...read], kept: older.length > 0 };
}

export function withTurn(turns: readonly ShownTurn[], turn: ShownTurn): ShownTurn[] {
  return turns.some((t) => t.turn_id === turn.turn_id) ? turns.map((t) => (t.turn_id === turn.turn_id ? (t.key ? { ...turn, key: t.key } : turn) : t)) : [...turns, turn];
}

/** `id` is `NEW_CONVERSATION` until the first turn names it, when `onNamed` moves the address. */
export function useAsk(id: string | null, onNamed: (conversation_id: string) => void) {
  const [snap, setSnap] = useState<AskSnapshot>(EMPTY);
  const streaming = useRef<string | null>(null);
  const poll = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idRef = useRef(id);
  // The next message starts a new conversation rather than being refused again.
  const missing = useRef(false);

  const load = useCallback(async (conversation_id: string | null): Promise<TurnStatus | null> => {
    const saved = savedConversation(conversation_id);
    const url = saved ? `${ENDPOINT}?conversation=${encodeURIComponent(saved)}&limit=${PAGE_TURNS}` : ENDPOINT;
    const res = await fetch(url, { cache: "no-store" }).catch(() => null);
    if (res?.status === 404 && conversation_id) {
      const gone = await readJson<{ missing?: boolean; message?: string; role: string; acts?: boolean; spend: MySpend; conversations?: ConversationRow[] }>(res);
      if (!gone?.missing || idRef.current !== conversation_id) return null;
      missing.current = true;
      // Unshared while open: it says so, and shows nothing it said.
      setSnap((s) => ({
        ...s,
        role: gone.role,
        acts: !!gone.acts,
        spend: gone.spend,
        conversations: gone.conversations ?? s.conversations,
        conversation: null,
        ...(s.shared ? { turns: [], sources: {}, earlier: false, shared: null, missing: NO_LONGER_SHARED } : { missing: gone.message ?? "That conversation cannot be found." }),
      }));
      return null;
    }
    if (!res?.ok) return null;
    const body = await readJson<{ role: string; acts?: boolean; spend: MySpend; conversations?: ConversationRow[]; conversation?: ConversationRow; turns?: SavedTurn[]; earlier?: boolean; sources?: Record<string, Source>; shared?: { by: string } } & Cards>(res);
    if (!body || idRef.current !== conversation_id) return null;
    setSnap((s) => {
      const saved = (body.turns ?? []).map(shown);
      const { turns, kept } = mergeLatest(s.turns, saved, streaming.current);
      const running = !streaming.current && saved.some((t) => t.status === "running");
      return {
        ...s,
        role: body.role,
        acts: !!body.acts,
        spend: body.spend,
        conversations: body.conversations ?? s.conversations,
        conversation: body.conversation ?? null,
        shared: body.shared ?? null,
        turns,
        earlier: kept ? s.earlier : !!body.earlier,
        sources: { ...s.sources, ...body.sources },
        ...withActs(s, body),
        link: streaming.current ? "streaming" : running ? "reconnecting" : "idle",
      };
    });
    return body.turns?.at(-1)?.status ?? null;
  }, []);

  const loadEarlier = useCallback(async (): Promise<boolean> => {
    const conversation_id = savedConversation(idRef.current);
    const first = snap.turns.find((t) => !t.live);
    if (!conversation_id || !first) return false;
    const res = await fetch(`${ENDPOINT}?conversation=${encodeURIComponent(conversation_id)}&limit=${PAGE_TURNS}&before=${encodeURIComponent(first.turn_id)}`, { cache: "no-store" }).catch(() => null);
    if (res?.status === 404) {
      await load(conversation_id);
      return false;
    }
    if (!res?.ok) return false;
    const body = await readJson<{ turns?: SavedTurn[]; earlier?: boolean; sources?: Record<string, Source> } & Cards>(res);
    if (!body || idRef.current !== conversation_id) return false;
    const fresh = (have: readonly ShownTurn[]) => {
      const ids = new Set(have.map((t) => t.turn_id));
      return (body.turns ?? []).map(shown).filter((t) => !ids.has(t.turn_id));
    };
    // Same turns, so the panel doesn't take it for a change to scroll to.
    setSnap((s) => {
      const above = fresh(s.turns);
      return { ...s, turns: above.length ? [...above, ...s.turns] : s.turns, earlier: !!body.earlier, sources: { ...s.sources, ...body.sources }, ...withActs(s, body) };
    });
    return fresh(snap.turns).length > 0;
  }, [snap.turns, load]);

  const loadTurn = useCallback(
    async (turn_id: string): Promise<void> => {
      const conversation_id = idRef.current;
      const res = await fetch(`${ENDPOINT}?turn=${encodeURIComponent(turn_id)}`, { cache: "no-store" }).catch(() => null);
      if (res?.status === 404) return void load(conversation_id);
      if (!res?.ok) return;
      const body = await readJson<{ spend: MySpend; turn?: SavedTurn; sources?: Record<string, Source> } & Cards>(res);
      if (!body?.turn || idRef.current !== conversation_id) return;
      const turn = shown(body.turn);
      setSnap((s) => ({
        ...s,
        spend: body.spend,
        turns: withTurn(s.turns, turn),
        sources: { ...s.sources, ...body.sources },
        ...withActs(s, body),
        link: streaming.current ? "streaming" : turn.status === "running" ? "reconnecting" : "idle",
      }));
    },
    [load],
  );

  // No stream here (reloaded, or dropped): read the turn's saved steps by id until it ends.
  const awaited = snap.link === "reconnecting" ? (snap.turns.findLast((t) => t.status === "running" && !t.live)?.turn_id ?? null) : null;
  useEffect(() => {
    // A teammate's running turns are its owner's.
    if (snap.link !== "reconnecting" || snap.shared) return;
    poll.current = setTimeout(() => void (awaited ? loadTurn(awaited) : load(idRef.current)), POLL_MS);
    return () => {
      if (poll.current) clearTimeout(poll.current);
    };
  }, [snap, awaited, load, loadTurn]);

  useEffect(() => {
    idRef.current = id;
    missing.current = false;
    if (streaming.current) return;
    setSnap((s) => ({ ...EMPTY, role: s.role, acts: s.acts, spend: s.spend, conversations: s.conversations, pause_usd: s.pause_usd }));
    void load(id);
  }, [id, load]);

  /** Finished turns keep their objects, so they don't render again. */
  const follow = useCallback(
    async (body: ReadableStream<Uint8Array>, turn_id: string, before: Part[], conversation_id: string | null): Promise<Sent> => {
      const live = perFrame<{ parts?: Part[]; meter?: Meter }>((patch) =>
        setSnap((s) => ({
          ...s,
          pause_usd: patch.meter?.pause_usd ?? s.pause_usd,
          turns: s.turns.map((t) => (t.turn_id === turn_id ? { ...t, ...(patch.parts && { parts: [...before, ...patch.parts] }), ...(patch.meter && { spent_usd: patch.meter.spent_usd }) } : t)),
        })),
      );
      let dropped = false;
      try {
        for await (const message of readUIMessageStream({ stream: chunks(body, (meter) => live.push({ meter })) })) live.push({ parts: message.parts });
      } catch {
        dropped = true;
      }
      live.flush();
      streaming.current = null;
      setSnap((s) => ({ ...s, link: dropped ? "reconnecting" : "idle" }));
      const status = await load(conversation_id);
      return { ok: true, status: dropped ? "running" : (status ?? "running") };
    },
    [load],
  );

  const send = useCallback(
    async (message: string, context: TurnContext, replaces_turn_id?: string | null, mentions?: Array<{ person_id: string }>, files?: Outgoing): Promise<Sent> => {
      const conversation_id = (!missing.current && savedConversation(id)) || undefined;
      const pending: ShownTurn = {
        turn_id: "pending",
        key: `sent-${crypto.randomUUID()}`,
        status: "running",
        note: null,
        started_at: new Date().toISOString(),
        finished_at: null,
        spent_usd: 0,
        replaces_turn_id: replaces_turn_id ?? null,
        retries: 0,
        wrote: null,
        question: message,
        context,
        pinned: null,
        files: files?.shown ?? [],
        parts: [],
        live: true,
      };
      streaming.current = "pending";
      setSnap((s) => ({ ...s, turns: [...s.turns, pending], link: "streaming" }));
      const drop = () => {
        streaming.current = null;
        setSnap((s) => ({ ...s, turns: s.turns.filter((t) => t.turn_id !== "pending"), link: "idle" }));
      };

      const res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversation_id, message, context, replaces_turn_id: replaces_turn_id ?? null, ...(mentions?.length ? { mentions } : {}), ...(files?.ids.length ? { files: files.ids } : {}) }),
      }).catch(() => null);
      if (!res) {
        drop();
        return { ok: false, message: "Signet could not be reached. Check your connection and send it again." };
      }
      if (!res.ok || !res.body) {
        drop();
        const body = await readJson<{ message?: string }>(res);
        return { ok: false, message: body?.message ?? "Signet could not start that. Send it again." };
      }

      const turn_id = res.headers.get("x-ask-turn") ?? "pending";
      const named = res.headers.get("x-ask-conversation");
      streaming.current = turn_id;
      setSnap((s) => ({ ...s, turns: s.turns.map((t) => (t.turn_id === "pending" ? { ...t, turn_id } : t)) }));
      if (named && named !== id) {
        idRef.current = named;
        missing.current = false;
        setSnap((s) => ({ ...s, missing: null }));
        onNamed(named);
      }
      return follow(res.body, turn_id, [], named ?? conversation_id ?? null);
    },
    [id, onNamed, follow],
  );

  /** Retry, and Keep going on a paused turn: the same turn resumes from its last saved step. */
  const retry = useCallback(
    async (turn: ShownTurn): Promise<Sent> => {
      const turn_id = turn.turn_id;
      streaming.current = turn_id;
      setSnap((s) => ({ ...s, turns: s.turns.map((t) => (t.turn_id === turn_id ? { ...t, status: "running", note: null, wrote: null, live: true } : t)), link: "streaming" }));
      const res = await fetch(`${ENDPOINT}/retry`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turn_id }) }).catch(() => null);
      if (!res?.ok || !res.body) {
        streaming.current = null;
        setSnap((s) => ({ ...s, link: "idle" }));
        void load(idRef.current);
        const body = res ? await readJson<{ message?: string }>(res) : null;
        const press = turn.status === "paused" ? "Keep going" : "Retry";
        return { ok: false, message: body?.message ?? (res ? `Signet could not carry that on. Press ${press} again.` : `Signet could not be reached. Check your connection and press ${press} again.`) };
      }
      return follow(res.body, turn_id, turn.parts, idRef.current);
    },
    [load, follow],
  );

  const stop = useCallback(async () => {
    const running = snap.turns.findLast((t) => t.status === "running");
    if (!running || running.turn_id === "pending") return;
    await fetch(`${ENDPOINT}?turn=${encodeURIComponent(running.turn_id)}`, { method: "DELETE" }).catch(() => null);
    if (!streaming.current) void load(idRef.current);
  }, [snap.turns, load]);

  /** The press endpoint checks the card and the person again before anything runs. Any press that went through, or a
   * refusal for how things stand, reads the conversation again. */
  const press = useCallback(
    async (card_id: string, decision: "accepted" | "rejected" | "fresh", edits?: Record<string, unknown>): Promise<Pressed> => {
      const res = await fetch(`${ENDPOINT}/press`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ card_id, decision, ...(edits ? { edits } : {}) }) }).catch(() => null);
      if (!res) return { ok: false, message: "Signet could not be reached. Check your connection and press again." };
      const body = await readJson<{ ok?: boolean; code?: string; message?: string; link?: { path?: unknown; expires_at?: unknown }; links?: unknown; download?: { path?: unknown; name?: unknown }; copy?: unknown; result?: { emailed_to?: unknown } }>(res);
      if (res.ok && body?.ok) {
        void load(idRef.current);
        const link =
          typeof body.link?.path === "string"
            ? { path: body.link.path, expires_at: typeof body.link.expires_at === "string" ? body.link.expires_at : null, emailed_to: typeof body.result?.emailed_to === "string" ? body.result.emailed_to : null }
            : null;
        const links: PressedLinks = Array.isArray(body.links)
          ? body.links.flatMap((l: { path?: unknown; label?: unknown }) => (typeof l?.path === "string" ? [{ path: l.path, label: typeof l.label === "string" ? l.label : null }] : []))
          : [];
        const download = typeof body.download?.path === "string" && body.download.path.startsWith("/") && typeof body.download.name === "string" ? { path: body.download.path, name: body.download.name } : null;
        return { ok: true, message: body.message ?? "Done.", ...(link ? { link } : {}), ...(links.length ? { links } : {}), ...(download ? { download } : {}), ...(typeof body.copy === "string" ? { copy: body.copy } : {}) };
      }
      if (body?.code && !FORM_CODES.has(body.code)) void load(idRef.current);
      return { ok: false, message: body?.message ?? "That did not go through. Press again.", ...(body?.code ? { code: body.code } : {}) };
    },
    [load],
  );

  /** Decides as Draft › Changes does, against the version the person read them against. */
  const decideChange = useCallback(
    async (input: { change_id: string; decision: "accepted" | "rejected"; edited_text?: string; seen_version?: number }): Promise<Decided> => {
      const res = await fetch(`${ENDPOINT}/press`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          card_id: input.change_id,
          decision: input.decision,
          ...(input.edited_text !== undefined ? { edits: { text: input.edited_text } } : {}),
          ...(input.seen_version !== undefined ? { seen_version: input.seen_version } : {}),
        }),
      }).catch(() => null);
      if (!res) return { ok: false, message: "Signet could not be reached. Check your connection and try again." };
      const body = await readJson<{ ok?: boolean; message?: string; touched?: TouchedEntry[]; facts?: TouchedFact[] }>(res);
      void load(idRef.current);
      if (res.ok && body?.ok) return { ok: true, message: body.message ?? "Done.", ...(body.touched ? { touched: body.touched } : {}), ...(body.facts ? { facts: body.facts } : {}) };
      return { ok: false, message: body?.message ?? "That did not go through. Try again." };
    },
    [load],
  );

  const undoTurn = useCallback(
    async (turn_id: string): Promise<Undid> => {
      const res = await fetch(`${ENDPOINT}/undo`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turn_id }) }).catch(() => null);
      if (!res) return { ok: false, message: "Signet could not be reached. Check your connection and press Undo again.", reversed: [], kept: [] };
      const body = await readJson<{ ok?: boolean; message?: string; reversed?: string[]; kept?: Kept[]; undo?: TurnUndo }>(res);
      if (body?.undo) setSnap((s) => ({ ...s, undo: { ...s.undo, [turn_id]: body.undo! } }));
      void load(idRef.current);
      return { ok: !!(res.ok && body?.ok), message: body?.message ?? "That did not go through. Press Undo again.", reversed: body?.reversed ?? [], kept: body?.kept ?? [] };
    },
    [load],
  );

  /** The flag is kept beside the turn and never sent to the model. */
  const flagTurn = useCallback(async (turn_id: string, note: string | null | "remove"): Promise<FlagResult> => {
    const remove = note === "remove";
    const res = await fetch(`${ENDPOINT}/flag`, { method: remove ? "DELETE" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(remove ? { turn_id } : { turn_id, note }) }).catch(() => null);
    if (!res) return { ok: false, message: "Signet could not be reached. Check your connection and try again." };
    const body = await readJson<{ ok?: boolean; flag?: TurnFlag; message?: string }>(res);
    if (!res.ok || !body?.ok) return { ok: false, message: body?.message ?? "That did not go through. Try again." };
    setSnap((s) => {
      const flags = { ...s.flags };
      if (remove) delete flags[turn_id];
      else flags[turn_id] = body.flag ?? { note: null };
      return { ...s, flags };
    });
    return { ok: true, message: remove ? "Flag taken back." : "Flagged. The people who check Signet's answers will see it." };
  }, []);

  return { ...snap, send, retry, stop, loadEarlier, press, decideChange, undoTurn, flagTurn, reload: () => load(idRef.current) };
}
