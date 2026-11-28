import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RefusalCode } from "@/lib/shell/me";
import { isActionRefusal } from "./refusal";
import { closedRefusal, movedOn, note, NOTES, refusal, REFUSALS, sentence, type RefusalKey } from "./refusals";

// Every refusal and every failed-turn note is an app sentence in one shape: what didn't
// happen, why, and who can or what to do next. Nothing in it names the
// provider, a dollar figure or a path, and what fills it is the app's own.

/** One filling for each entry, typed so a new entry can't go untested. */
const ARGS: { [K in RefusalKey]: Parameters<(typeof REFUSALS)[K]> } = {
  ask_acts_off: [],
  role_writer: [],
  role_super_admin: [],
  act_rfp_missing: [],
  person_missing: [],
  intake_missing: [],
  intake_decided: [],
  area_missing: [],
  closed: [{ state: "lost_closed" }],
  outside_no_card: [],
  act_failed: [{ act: "Add a task" }],
  proposal_prose: [],
  proposal_holder_missing: [],
  sme_to_away: [{ who: "Neil Brooks", until: "Oct 14", area: "pricing", cover: "Maria Lopez" }],
  sme_to_gone: [{ who: "Neil Brooks", area: "pricing", cover: null }],
  input_misfit: [],
  call_other: [],
  card_gone: [],
  card_decided: [{ decision: "accepted" }],
  card_not_person: [],
  card_not_mine: [{ owner: "Wyn Okafor" }],
  card_sealed: [],
  card_uncardable: [],
  card_moved_on: [{ what: "the plan" }],
  card_moved_on_theirs: [{ what: "the plan", owner: "Wyn Okafor" }],
  card_fresh_theirs: [{ owner: "Wyn Okafor" }],
  card_fixed: [],
  card_agent_theirs: [{ owner: "Wyn Okafor" }],
  card_agent_moved_on: [{ what: "the plan" }],
  card_agent_fresh: [],
  card_bad_input: [],
  card_person_field: [{ fields: "rationale" }],
  card_confirm_ask_only: [],
  card_person_missing: [{ field: "What the reviewer should check" }],
  card_person_unpicked: [{ field: "Decision" }],
  card_person_unchosen: [{ noun: "line of business" }],
  card_person_unticked: [{ field: "Every downloadable file was checked" }],
  card_items_none: [],
  card_no_source: [],
  card_not_their_words: [],
  card_source_gone: [],
  list_no_read: [],
  list_confirmed: [],
  list_not_whole: [{ unread: 0, read_once: 3, pending: [2, 3], pages_not_read: [5] }],
  list_kinds_open: [{ count: 3 }],
  list_text_open: [{ count: 3 }],
  text_not_checked: [{ file: "Scan.pdf" }],
  list_not_confirmed: [{ file: "FAU 2027-ITN-0008-AK.pdf" }],
  drafter_stopped: [{ scope: "person" }],
  run_over_allowance: [],
  act_no_change: [{ what: "That file" }],
  step_running: [{ step: "The inventory" }],
  step_not_stopped: [],
  job_no_actor: [],
  job_turned_off: [],
  job_no_account: [],
  signed_out: [],
  conversation_missing: [],
  turn_missing: [],
  flag_unfinished: [],
  flag_note_long: [],
  message_empty: [],
  edit_unfinished: [],
  retry_not_failed: [],
  retry_max: [{ tries: 3 }],
  retry_moved_on: [],
  continue_not_paused: [],
  continue_moved_on: [],
  undo_running: [],
  undo_drafting: [],
  undo_run_going: [],
  undo_nothing_left: [],
  undo_all_kept: [],
  call_missing: [],
  call_was_undo: [],
  call_reads_only: [],
  call_drafting: [],
  call_run_going: [],
  call_nothing_left: [],
  call_all_kept: [],
  ask_off: [],
  ask_acts_route_off: [],
  as_json: [{ what: "press" }],
  request_shape: [{ says: "Name the turn to undo." }],
  turn_needs_path: [],
  workflow_unknown: [],
  conversation_needs_rfp: [],
  conversation_rfp_missing: [],
  conversation_one_rfp: [],
  page_path: [],
  page_unread: [{ path: "/settings/billing" }],
  page_missing: [{ path: "/rfps/x/plan" }],
  item_unread: [],
  conversation_running: [],
  conversation_card_waiting: [],
  conversation_title: [],
  conversation_share_practice: [],
  insight_full: [{ max: 12 }],
  insight_unshown: [{ says: "Requirements has only 2 questions there, too few for a table." }],
  insight_missing: [],
  insight_kept: [{ title: "Requirements, Acme Freight" }],
  ask_file_missing: [],
  ask_note_words: [{ did: "That note was not kept", why: "a note is one line of up to 200 characters" }],
  ask_note_same: [{ did: "That note was not kept", for: "for you", group: "Your notes for Signet" }],
  ask_notes_full: [{ max: 20, for: "for everyone", group: "Everyone's notes for Signet" }],
  ask_note_missing: [],
  feedback_empty: [],
  feedback_long: [{ max: 4000 }],
  feedback_picture: [],
  feedback_missing: [],
  feedback_today: [{ max: 30 }],
  ask_note_outside: [{ did: "That note was not kept" }],
  insight_not_table: [],
};

const entries = (Object.keys(REFUSALS) as RefusalKey[]).map((key) => ({ key, entry: (REFUSALS[key] as (...a: unknown[]) => ReturnType<(typeof REFUSALS)[RefusalKey]>)(...ARGS[key]) }));
const shaped = entries.flatMap(({ key, entry }) => ("machine" in entry ? [] : [{ key, ...entry }]));
const notes = (Object.keys(NOTES) as (keyof typeof NOTES)[]).map((key) => ({ key, ...NOTES[key] }));

/** Words and marks no sentence a person reads carries. */
const NEVER: [string, RegExp][] = [
  ["first person", /\bI\b|\bI'm\b|\bI've\b/],
  ["an em dash", /—/],
  ["a raw enum", /_/],
  ["the provider's name", /openai|typesafe|\bgpt/i],
  ["a dollar figure", /\$/],
  ["a path", /(^|\s)\/[a-z]|\w\/\w/i],
  ["'yet'", /\byet\b/i],
];

describe("refusals: the copy table", () => {
  it("gives every person-facing entry the shape: what, why, then a next sentence", () => {
    expect(shaped.length).toBeGreaterThan(25);
    for (const s of [...shaped, ...notes]) {
      const where = `${s.key}: ${s.did}: ${s.why}. ${s.next}`;
      expect(s.did, where).toMatch(/^[A-Z][^.:]*[^.:\s]$/);
      // Why runs on from the colon, lower case unless it starts with the app's own name for something.
      expect(s.why, where).toMatch(/^([a-z]|Ask |Signet |Draft all |Insights )[^]*[^.\s]$/);
      expect(s.next, where).toMatch(/^[A-Z][^]*\.$/);
      for (const [what, re] of NEVER) expect(re.test(`${s.did} ${s.why} ${s.next}`), `${where} has ${what}`).toBe(false);
    }
  });

  it("joins the shape into one sentence that ends with a period", () => {
    expect(sentence(REFUSALS.role_writer())).toBe("That change was not made: your role reads this but does not change it. A writer or a super admin can make it.");
    expect(note("spend_pool")).toBe("Signet stopped: the team's AI allowance for this week is used up. Settings › System shows the week's spend; the allowance is set by policy.");
    expect(note("no_answer")).toBe("Signet stopped: it gave no answer. Try again, or ask it in other words.");
    for (const { entry } of entries) expect(sentence(entry)).toMatch(/[.]$/);
  });

  it("keeps machine lines terse, and still free of the provider, dollars and first person", () => {
    const machine = entries.flatMap(({ key, entry }) => ("machine" in entry ? [{ key, text: entry.machine }] : []));
    expect(machine.length).toBeGreaterThan(5);
    for (const m of machine) for (const [what, re] of NEVER.slice(0, 5)) expect(re.test(m.text), `${m.key} has ${what}`).toBe(false);
  });

  it("returns the one refusal shape, with the entry's code", () => {
    const r = refusal("card_not_mine", { owner: "Wyn Okafor" });
    expect(isActionRefusal(r)).toBe(true);
    expect(r).toMatchObject({ code: "not_allowed", message: "That press did not count: the card belongs to Wyn Okafor. They can press it." });
    expect(refusal("input_misfit", { says: "title: Too small" }).message).toBe("title: Too small");
    expect(refusal("input_misfit").message).toBe("That input does not fit this act.");
  });

  it("reads every request gate's refusal as the one shape, the operator's too", () => {
    const gates: Record<RefusalCode, true> = { signed_out: true, read_only: true, super_admin: true, operator: true };
    for (const code of Object.keys(gates)) expect(isActionRefusal({ ok: false, code, error: "No.", message: "No." }), code).toBe(true);
  });

  it("says how a closed RFP was closed, in its state's own word", () => {
    const CLOSED_AS = { won_closed: "won", lost_closed: "lost", no_pursue_closed: "not pursued", cancelled_closed: "cancelled", withdrawn_closed: "withdrawn" };
    for (const [state, word] of Object.entries(CLOSED_AS)) {
      const r = closedRefusal(state);
      expect(r.code).toBe("rfp_closed");
      expect(r.message).toBe(`Nothing on this RFP changes: it is closed (${word}). Any writer can reopen it from More for this RFP in its header.`);
    }
    expect(closedRefusal(null).message).toBe("Nothing on this RFP changes: it is closed. Any writer can reopen it from More for this RFP in its header.");
  });

  it("names what a card read that moved on, as the app names it", () => {
    expect(movedOn({ "tasks:t-1": "a", "plan:r-1": "b" }, { "tasks:t-1": "a", "plan:r-1": "c" })).toBe("the plan");
    expect(movedOn({ "tasks:t-1": 1 }, { "tasks:t-1": 2, "rfp_opportunities:r-1": "x" })).toBe("the RFP's deadline");
    expect(movedOn({ "tasks:t-1": 1 }, { "tasks:t-1": "1" })).toBe("the record it read");
    expect(movedOn(null, undefined)).toBe("the record it read");
    expect(movedOn({ "mystery:1": "a" }, { "mystery:1": "b" })).toBe("the record it read");
  });
});

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("refusals: one place for the words", () => {
  it("leaves no sentence written in place at Ask's and the acts' refusals", () => {
    const src = join(process.cwd(), "src");
    const offenders = ["lib/actions", "lib/ask", "app/api/ask"]
      .flatMap((dir) => sources(join(src, dir)))
      .filter((file) => !file.endsWith(join("actions", "refusals.ts")))
      .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/\brefuse\(\s*"[a-z_]+",\s*["'`]/g)].map((m) => `${file.slice(src.length + 1)}: ${m[0]}`));
    expect(offenders).toEqual([]);
  });
});
