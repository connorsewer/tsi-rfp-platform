import fs from "node:fs";
import { asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { accounts, ask_conversations, ask_parts, ask_turn_flags, ask_turns } from "@/lib/domain/schema";
import { clipAtWord } from "@/lib/text/clip";
import { scrub } from "./store";
import { questionOf } from "./trace";

/**
 * A flagged turn as a scenario stub for the eval fixture (docs/evals/ask.md, "Real use"): what the
 * person asked and from which page, with the checks left empty for a person to fill. It is a draft,
 * not a scenario: it sits in `evals/ask/stubs/` where nothing reads it, and a person reads
 * the answer, writes what should have happened, rewords any real name or number, and moves it to
 * `evals/ask/scenarios/`. Recording is the normal re-record.
 */

export const STUB_DIR = "evals/ask/stubs";
const EARLIER_TURNS = 4;

const WHO = { super_admin: "SA", writer: "W1", viewer: "V" } as const;

/**
 * A stub's label is FLAG-n, never an R- number: R- numbers are the coordinator's to give (CONVENTIONS.numbers),
 * and a stub that took the next free one clashed with a scenario another PR was adding. The scenario
 * schema refuses a FLAG id, so a stub runs only once a person gives it its R- number.
 */
export const flagLabel = (n: number) => `FLAG-${n}`;

/** The next free FLAG label among the stubs. */
export function nextFlag(dirs: readonly string[] = [STUB_DIR]): string {
  let top = 0;
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const n = /^FLAG-(\d+)\.json$/.exec(f)?.[1];
      if (n) top = Math.max(top, Number(n));
    }
  }
  return flagLabel(top + 1);
}

export const isFlagLabel = (id: string) => /^FLAG-\d+$/.test(id);

/** A real RFP's id in a page's path becomes the fixture's token for the RFP it should be run against. */
function pageOf(path: string, rfp_id: string | null | undefined): string {
  const bare = path.split("#")[0];
  return rfp_id ? bare.replaceAll(rfp_id, "{DRAFT}") : bare;
}

export type Stub = { ok: true; id: string; stub: Record<string, unknown> } | { ok: false; message: string };

/** `answer: false` leaves out what Ask said, for a reader that must not see answer text (D-231). */
export function caseStub(db: Db, turn_id: string, opts: { id?: string; answer?: boolean } = {}): Stub {
  const turn = db
    .select({
      turn: ask_turns,
      owner: ask_conversations.actor_id,
      rfp_id: ask_conversations.rfp_id,
      flag: ask_turn_flags,
    })
    .from(ask_turns)
    .innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id))
    .leftJoin(ask_turn_flags, eq(ask_turn_flags.turn_id, ask_turns.turn_id))
    .where(eq(ask_turns.turn_id, turn_id))
    .get();
  if (!turn) return { ok: false, message: "No such turn in this database." };
  if (!turn.flag)
    return {
      ok: false,
      message: "That turn is not flagged. Only a turn a person flagged as wrong becomes a case.",
    };

  const turns = db.select().from(ask_turns).where(eq(ask_turns.conversation_id, turn.turn.conversation_id)).orderBy(asc(ask_turns.ordinal)).all();
  // A replaced question gave way to its edit: the conversation Ask read is the ones not replaced.
  const replaced = new Set(turns.map((t) => t.replaces_turn_id).filter(Boolean));
  const chain = turns.filter((t) => !replaced.has(t.turn_id) && t.ordinal <= turn.turn.ordinal);
  const upTo = chain.slice(-1 - EARLIER_TURNS);

  const say: string[] = [];
  for (const t of upTo) {
    const parts = db.select().from(ask_parts).where(eq(ask_parts.turn_id, t.turn_id)).orderBy(asc(ask_parts.ordinal)).all();
    const q = questionOf(parts.filter((p) => p.role === "user").map((p) => p.part));
    if (q) say.push(scrub(q));
  }
  if (!say.length) return { ok: false, message: "That turn has no question saved." };

  const parts = db.select().from(ask_parts).where(eq(ask_parts.turn_id, turn_id)).orderBy(asc(ask_parts.ordinal)).all();
  const answer = parts
    .filter((p) => p.role === "assistant")
    .map((p) => p.part as { type?: string; text?: string })
    .filter((p) => p.type === "text" && p.text)
    .map((p) => p.text!.trim())
    .join(" ");
  const tools = [
    ...new Set(
      parts
        .filter((p) => p.role === "assistant")
        .map((p) => String((p.part as { type?: string }).type ?? ""))
        .filter((t) => t.startsWith("tool-"))
        .map((t) => t.slice(5)),
    ),
  ];
  const role = db.select({ role: accounts.role }).from(accounts).where(eq(accounts.actor_id, turn.owner)).get()?.role ?? "writer";
  const context = turn.turn.context as {
    path?: string;
    selection?: string | null;
    question_ids?: string[];
  };
  const id = opts.id ?? nextFlag();
  if (!isFlagLabel(id)) return { ok: false, message: `A stub is labelled FLAG-n, not ${id}. Its R- number comes from the coordinator when it becomes a scenario.` };

  const note = [
    "Draft from a turn a person flagged as wrong. Fill in expect: what should have happened. Check class, step, acts and who, and reword any real name or number. Ask the coordinator for its R- number, set id to it, move this to evals/ask/scenarios/<that number>.json, and re-record.",
    turn.flag.note ? `They said: ${scrub(turn.flag.note)}` : null,
    answer && opts.answer !== false ? `Signet said: ${clipAtWord(scrub(answer), 400)}` : null,
    tools.length ? `Tools it called: ${tools.join(", ")}.` : null,
    say.length > 1 ? `The conversation had ${say.length - 1} earlier ${say.length === 2 ? "message" : "messages"}; they are the first of say.` : null,
    context.selection ? "The person had text selected on the page; set selection." : null,
    context.question_ids?.length ? "The person had questions picked; set questions." : null,
  ]
    .filter(Boolean)
    .join(" ");

  return {
    ok: true,
    id,
    stub: {
      id,
      step: 1,
      class: "read",
      who: WHO[role as keyof typeof WHO] ?? "W1",
      where: pageOf(context.path ?? "/today", turn.rfp_id),
      say,
      expect: [],
      never: [],
      note,
    },
  };
}
