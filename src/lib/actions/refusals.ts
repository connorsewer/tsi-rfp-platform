import { rfpIs } from "@/lib/rfp/state-words";
import { refuse, type ActionRefusal, type ActionRefusalCode } from "./refusal";
import { PICTURE_MAX_MB } from "@/lib/feedback/limits";

/**
 * Every sentence an act, a card, Ask's routes and its store refuse with, in one place
 * and one shape: what didn't happen, why, and who can or what to do next ("That change wasn't
 * made: your role reads this but doesn't change it. A writer or a super admin can make it."). The
 * app's voice: never first person, no em dash, acts named as GLOSSARY names them, a role by its
 * name and never a person's id.
 *
 * What fills a sentence is the app's own and nothing else: a name
 * from the roster, a page's title, an act's title, a state through its label, a count. Never text
 * from outside TSI, and never the model's words. `refusals.test.ts` walks the table.
 *
 * A `machine` line reaches no person: a hand-made request, or a tool's answer to the model (a
 * path it can't read). Those stay terse, and the shape test skips them.
 */
interface Shaped {
  code: ActionRefusalCode;
  did: string;
  /** Why, starting lower case. */
  why: string;
  /** Who can, or what to do next: a sentence of its own. */
  next: string;
}
interface Machine {
  code: ActionRefusalCode;
  machine: string;
}
type Entry = Shaped | Machine;

/** What a card read, by its version key's table, as the app names it: "the plan changed after this card was made". */
const VERSIONED: Record<string, string> = {
  plan: "the plan",
  tasks: "the task",
  project_milestones: "the milestone",
  required_artifacts: "the forms",
  kickoff: "the kick-off",
  policy_values: "the policy",
  rfp_opportunities: "the RFP's deadline",
  rfps: "the RFP list",
  rfp_owners: "the RFP's owners",
  rfp_details: "the RFP's details",
  rfp_state: "the RFP's stage",
  crm_match: "the CRM match",
  people: "the person",
  domain_owners: "the subject area",
  leaver: "the leaver's questions",
  recheck: "the entries due",
  intake_events: "the intake item",
  intake_waiting: "the items waiting to be read",
  mailbox: "the mailbox",
  areas: "the subject area",
  crm_rfp: "the RFP's CRM record",
  crm_sync: "what the CRM holds",
  crm_release: "the deleted CRM record",
  portal_watch: "what the buyer portals list",
  section: "the section",
  drafting: "the questions to draft",
  content_items: "the library entry",
  proposed_changes: "the proposed change",
  fact_values: "the fact",
  fact_requests: "the fact's request",
  facts_registry: "the fact",
  fact_stewardship: "who keeps the fact",
  fact_proposals: "the proposed figure",
  proposal: "the proposal's details",
  // What Decision's and Plan & assign's always-human cards stand on.
  triage_decision_packages: "the decision package",
  bid_decisions: "the pursue decision",
  pre_decision_work_authorizations: "the work authorized before the decision",
  support_tier: "the support tier",
  // The rest of wave 2b's always-human cards: a gate, an answer, Files and checks, closing, intake, Submit and Debrief.
  requirement_gates: "the gate",
  requirements: "the requirement",
  response_items: "the answer",
  package_items: "the RFP's files",
  ask_files: "the attached file",
  portal_checklists: "the Triage checks",
  submission_method: "how it is submitted",
  rfp_duplicates: "the RFPs it may duplicate",
  intake_offers: "what the intake item offers",
  rfp: "the RFP's stage",
  final_qa: "final QA",
  placement: "where the response meets it",
  stage_checks: "the stage's checks",
  outcome_records: "the recorded outcome",
  outcome_notes: "the outcome read from the buyer's notice",
  // The records whose words an always-human card's wording records.
  sme_questions: "the expert question",
  buyer_questions: "the question for the buyer",
  addendum_answers: "the addendum's answer",
  extracted_fields: "the field",
};

/** The first record a card read that has a different version now, as the app names it. */
export function movedOn(read: Record<string, number | string> | null, now: Record<string, number | string> | null | undefined): string {
  const was = read ?? {};
  const is = now ?? {};
  const keys = [...new Set([...Object.keys(was), ...Object.keys(is)])].sort();
  const moved = keys.find((k) => String(was[k]) !== String(is[k]));
  return (moved && VERSIONED[moved.split(":")[0]]) || "the record it read";
}

export const REFUSALS = {
  ask_acts_off: () => ({ code: "not_allowed", did: "That change was not made", why: "Signet does not make changes here", next: "Make it on the page, with its own button." }),
  role_writer: () => ({ code: "not_allowed", did: "That change was not made", why: "your role reads this but does not change it", next: "A writer or a super admin can make it." }),
  role_super_admin: () => ({ code: "not_allowed", did: "That change was not made", why: "it is a super admin's to make", next: "A super admin can make it on its page." }),
  // D-132: an RFP no row has and someone else's practice RFP read alike.
  act_rfp_missing: () => ({ code: "invalid_input", did: "That change was not made", why: "that RFP cannot be found", next: "Open it from RFPs and make the change there." }),
  // A person an act names who isn't on People.
  person_missing: () => ({ code: "invalid_input", did: "That change was not made", why: "that person is not on People", next: "Open People and pick them there." }),
  intake_missing: () => ({ code: "invalid_input", did: "That change was not made", why: "that intake item cannot be found", next: "Open it from Intake and decide it there." }),
  intake_decided: () => ({ code: "invalid_input", did: "That change was not made", why: "that intake item is already on an RFP or closed", next: "Open it from Intake to see what was decided." }),
  area_missing: () => ({ code: "invalid_input", did: "That change was not made", why: "that subject area is not on People any more", next: "Open People and pick it there." }),
  closed: (a: { state: string | null | undefined }) => ({
    code: "rfp_closed",
    did: "Nothing on this RFP changes",
    // How it closed, in the stage bar's words (`rfpIs`): "closed (lost)".
    why: `it is ${a.state?.endsWith("_closed") ? rfpIs(a.state) : "closed"}`,
    next: "Any writer can reopen it from More for this RFP in its header.",
  }),
  outside_no_card: () => ({
    code: "not_allowed",
    did: "That change was not made",
    why: "this conversation read text from outside TSI, so Signet puts its changes on cards, and this act has none",
    next: "Make it on the page, with its own button.",
  }),
  act_failed: (a: { act: string }) => ({ code: "invalid_input", did: `${a.act} did not run`, why: "the act gave no reason", next: "Try it on its page." }),
  // The proposal's own sentences go to the buyer with no source or check behind them, so a person types them.
  proposal_prose: () => ({ code: "not_allowed", did: "The proposal's details were not saved", why: "its own sentences are a person's to write", next: "Type them on Draft › Proposal." }),
  // D-194 3e: a proposal whose record doesn't say what holds the fact is never added as TSI's.
  proposal_holder_missing: () => ({ code: "invalid_input", did: "That fact was not added", why: "its proposal does not say what holds it", next: "Do not add it, and propose it again on its gate." }),
  // Only the person's own @-pick names an expert, and only someone who can be asked now.
  sme_to_away: (a: { who: string; until: string; area: string; cover: string | null }) => ({
    code: "not_allowed",
    did: `No question was drafted to ${a.who}`,
    why: `they are away through ${a.until}`,
    next: a.cover ? `${a.cover} covers ${a.area}. Pick ${a.cover} with @ instead.` : `Nobody else covers ${a.area}. Ask again once ${a.who} is back.`,
  }),
  sme_to_gone: (a: { who: string; area: string | null; cover: string | null }) => ({
    code: "not_allowed",
    did: `No question was drafted to ${a.who}`,
    why: "they cannot be asked any more",
    next: a.cover && a.area ? `${a.cover} covers ${a.area}. Pick ${a.cover} with @ instead.` : "Leave the subject area to choose who is asked.",
  }),
  /** The field and what's wrong with it, as the act's own schema says (`withField`): the model reads it and fixes the call. */
  input_misfit: (a: { says?: string } = {}) => ({ code: "invalid_input", machine: a.says || "That input does not fit this act." }),
  call_other: () => ({ code: "invalid_input", machine: "That call id belongs to a different call. Give each tool call its own id." }),

  card_gone: () => ({ code: "stale_card", did: "That press did not count", why: "the card is gone", next: "Make a fresh card." }),
  card_decided: (a: { decision: string }) => ({
    code: "stale_card",
    did: "That press did not count",
    why: `the card was already ${a.decision === "rejected" ? "dismissed" : "pressed"}`,
    next: "Make a fresh card to act again.",
  }),
  card_not_person: () => ({ code: "not_allowed", did: "That press did not count", why: "only a person can press a card", next: "Press it in the Ask panel." }),
  card_not_mine: (a: { owner: string }) => ({ code: "not_allowed", did: "That press did not count", why: `the card belongs to ${a.owner}`, next: "They can press it." }),
  card_sealed: () => ({ code: "stale_card", did: "That press did not count", why: "the card changed after it was made", next: "Make a fresh card." }),
  card_uncardable: () => ({ code: "stale_card", did: "That press did not count", why: "that act cannot be pressed from a card any more", next: "Make the change on its page." }),
  card_moved_on: (a: { what: string }) => ({ code: "moved_on", did: "Nothing was changed", why: `${a.what} changed after this card was made`, next: "Make a fresh card to act on it as it is now." }),
  /** The same card, read by someone its maker shared it with: only the maker makes a fresh card. */
  card_moved_on_theirs: (a: { what: string; owner: string }) => ({ code: "moved_on", did: "Nothing was changed", why: `${a.what} changed after this card was made`, next: `${a.owner} can make a fresh card.` }),
  card_fresh_theirs: (a: { owner: string }) => ({ code: "not_allowed", did: "No fresh card was made", why: `the card belongs to ${a.owner}`, next: "They can make a fresh card from it." }),
  card_fixed: () => ({ code: "invalid_input", did: "That press did not count", why: "the card does not offer that change", next: "Make a fresh card with the new value." }),
  /** An outside agent's card (D-189): only the person it was filed for presses it, from their Today; the agent makes any fresh one. */
  card_agent_theirs: (a: { owner: string }) => ({ code: "not_allowed", did: "That press did not count", why: `an agent filed this card for ${a.owner}`, next: "Only they can press it, from their Today." }),
  card_agent_moved_on: (a: { what: string }) => ({ code: "moved_on", did: "Nothing was changed", why: `${a.what} changed after the agent made this card`, next: "Decline it, and the agent can make a fresh one." }),
  card_agent_fresh: () => ({ code: "not_allowed", did: "No fresh card was made", why: "an agent made this card", next: "Decline it, and the agent can make a fresh one." }),
  // How things stand, not a form error: the card's input is fixed, so pressing again, or a fresh card from it, refuses the same way.
  card_bad_input: () => ({ code: "stale_card", did: "Nothing was changed", why: "the act could not run as the card has it", next: "Make the change on its page." }),
  /**
   * D-181 rule 12: Ask asked for an always-human card with a field only the person fills (their reason, their pick),
   * or for one at all from somewhere other than a conversation. Its answer to the model: the card is made with those fields empty.
   */
  card_person_field: (a: { fields: string }) => ({ machine: `${a.fields} ${a.fields.includes(",") ? "are" : "is"} the person's to fill on the card. Call it again without ${a.fields.includes(",") ? "them" : "it"}; never pick or write for them.`, code: "invalid_input" }),
  /**
   * Ask asked for a card whose wording is the record without naming words it read that the
   * wording came from, or named a record that holds none. Ask's words never go on a card alone.
   */
  card_no_source: (a: { own?: boolean } = {}) => ({
    machine: a.own
      ? "The record holds no words this value came from, so this card cannot show them. Make no card: give the person its page with page_open."
      : 'This card shows your wording only beside the words it came from. Call it again with `source`: the id of the record you read them in this conversation, or "message" when they are in the person\'s message this turn. If nothing you read holds them, ask the person where they come from and make no card.',
    code: "invalid_input",
  }),
  /** D-421: a card whose words must be the person's own, from their message this turn, named another source or reworded them. */
  card_not_their_words: () => ({
    machine:
      'This card holds only the person\'s own words from their message this turn, as they wrote them: trim them or fix a typo, never reword, and name `source` "message". If their message this turn does not hold the words, make no card: ask them to send the words they want in the answer.',
    code: "invalid_input",
  }),
  /** The same, for a fresh card: the record the card's wording came from holds no words any more. */
  card_source_gone: () => ({ code: "moved_on", did: "No fresh card was made", why: "the words this card's wording came from are gone", next: "Make the change on its page." }),
  card_confirm_ask_only: () => ({ code: "not_allowed", did: "No card was made", why: "an always-human act goes on a card only in a person's own Ask conversation", next: "Do it on its page." }),
  /** A confirm card pressed without a field the act needs from the person: a form error, so the card keeps its button. */
  card_person_missing: (a: { field: string }) => ({ code: "invalid_input", did: "Nothing was recorded", why: `the card's field "${a.field}" is empty`, next: "Fill it in and press again." }),
  /** The same, for a choice nothing is picked in, or a box the act needs ticked. */
  card_person_unpicked: (a: { field: string }) => ({ code: "invalid_input", did: "Nothing was recorded", why: `nothing is picked for "${a.field}"`, next: "Choose one and press again." }),
  /** D-435: the same, for a choice that names its thing (`PersonField.noun`): the words name it. */
  card_person_unchosen: (a: { noun: string }) => ({ code: "invalid_input", did: "Nothing was recorded", why: `no ${a.noun} is chosen`, next: `Choose ${/^[aeiou]/i.test(a.noun) ? "an" : "a"} ${a.noun}, then press the button again.` }),
  card_person_unticked: (a: { field: string }) => ({ code: "invalid_input", did: "Nothing was recorded", why: `the box "${a.field}" is not selected`, next: "Select the box if this is true, and press again." }),
  /** The person unchecked every record a card listed: nothing is left to run on. */
  card_items_none: () => ({ code: "invalid_input", did: "Nothing was recorded", why: "every item on the card is unchecked", next: "Check at least one, or dismiss the card." }),

  // Confirming a file's requirements list (parsing step 3, D-196)
  list_no_read: () => ({ code: "invalid_input", did: "The list was not confirmed", why: "that file has not been read for requirements", next: "Read it from its row on Files, then confirm its list." }),
  list_confirmed: () => ({ code: "invalid_input", did: "Nothing changed", why: "that list is already confirmed on its latest read", next: "It says who confirmed it, on Requirements." }),
  list_not_whole: (a: { unread: number; read_once: number; /** Scanned pages still waiting to be read (parsing step 4). */ pending?: number[]; /** Scanned pages that couldn't be read, named on Files. */ pages_not_read?: number[] }) => {
    const pages = (n: number[]) => (n.length === 1 ? `page ${n[0]}` : `pages ${n.join(", ")}`);
    const pending = a.pending ?? [];
    const named = a.pages_not_read?.length ? ` (${pages(a.pages_not_read)} could not be read from the scan)` : "";
    return {
      code: "invalid_input",
      did: "The list was not confirmed",
      // Rows read once are refused like unread passages: the second read never checked them.
      why: pending.length
        ? `${pages(pending)} of the file ${pending.length === 1 ? "is" : "are"} a scanned page still being read${named}`
        : a.unread || !a.read_once
          ? `some of the file is still unread${named}`
          : `the second read never checked ${a.read_once === 1 ? "1 row" : `${a.read_once} rows`} of it${named}`,
      next: pending.length ? "Wait for the scanned pages to finish, then confirm." : "Read it again to finish, then confirm.",
    };
  },
  list_kinds_open: (a: { count: number }) => ({
    code: "invalid_input",
    did: "The list was not confirmed",
    why: a.count === 1 ? "the type of 1 row still needs confirming" : `the types of ${a.count} rows still need confirming`,
    next: "Choose the type of each one, then confirm.",
  }),
  /** Parsing step 4: rows read from a scanned page need a person to check their words against the scan first. */
  list_text_open: (a: { count: number }) => ({
    code: "invalid_input",
    did: "The list was not confirmed",
    why: `the words of ${a.count === 1 ? "1 row have not" : `${a.count} rows have not`} been checked against the scan`,
    next: "Check the words of each against the page, then confirm.",
  }),
  /** Parsing step 4: a question read from a scan isn't drafted until a person checks its words against the page. */
  text_not_checked: (a: { file: string }) => ({ code: "invalid_input", did: "Nothing was drafted", why: `the words read from ${a.file} have not been checked against the scan`, next: "Check them against the page on Requirements." }),
  /** D-196, the hold on Draft: a question read from a file waits on a person's confirm of that file's list. */
  list_not_confirmed: (a: { file: string }) => ({ code: "invalid_input", did: "Nothing was drafted", why: `the requirements list read from ${a.file} is not confirmed`, next: "Check it against the RFP's pages and confirm it on Requirements." }),

  drafter_stopped: (a: { scope: "person" | "pool" | "people"; period?: "day" | "week" }) => ({
    code: "over_allowance",
    did: "The drafter did not run",
    why: a.scope === "person" ? ownAllowance(a.period).why : a.scope === "people" ? NOTES.spend_people.why : NOTES.spend_pool.why,
    next: a.scope === "person" ? ownAllowance(a.period).next : NOTES.spend_pool.next,
  }),

  // A background run a person starts and pays for (D-182)
  run_over_allowance: (a?: { period?: "day" | "week" }) => ({ code: "over_allowance", did: "Nothing was started", why: ownAllowance(a?.period).why, next: ownAllowance(a?.period).next }),

  job_no_actor: () => ({ code: "not_allowed", did: "Nothing was done", why: "nobody is named on this job, so it cannot act for anyone", next: "Start it again from the page." }),
  job_turned_off: () => ({ code: "not_allowed", did: "Nothing more was done", why: "the person who started this cannot sign in any more", next: "Someone who can should start it again." }),
  job_no_account: () => ({ code: "not_allowed", did: "Nothing more was done", why: "the person who started this has no account", next: "Someone who can sign in should start it again." }),

  signed_out: () => ({ code: "not_allowed", did: "Signet cannot answer", why: "you are signed out", next: "Sign in again to use Ask." }),
  conversation_missing: () => ({ code: "not_allowed", did: "That conversation cannot be opened", why: "it is not one of yours, or its link is wrong", next: "What you ask next starts a new one." }),
  conversation_running: () => ({ code: "invalid_input", did: "That conversation was not deleted", why: "Signet is still working in it", next: "Delete it once that finishes." }),
  conversation_card_waiting: () => ({ code: "invalid_input", did: "That conversation was not deleted", why: "its card on Needs you is still waiting", next: "Decide it first." }),
  conversation_title: () => ({ code: "invalid_input", did: "The name was not changed", why: "a conversation's name is 1 to 80 characters", next: "Type a shorter name, or press Esc to keep it." }),
  conversation_share_practice: () => ({ code: "invalid_input", did: "That conversation was not shared", why: "it read your practice RFP", next: "It stays yours." }),
  turn_missing: () => ({ code: "not_allowed", did: "Nothing was done", why: "that turn is not one of yours, or it no longer exists", next: "Open the conversation again from Your conversations." }),
  flag_unfinished: () => ({ code: "invalid_input", did: "That answer was not flagged", why: "only a finished answer can be", next: "Flag it once Signet has finished." }),
  flag_note_long: () => ({ code: "invalid_input", did: "That answer was not flagged", why: "what was wrong is 500 characters at most", next: "Say it shorter, or leave the line empty." }),
  message_empty: () => ({ code: "invalid_input", did: "Nothing was sent", why: "the message is empty", next: "Type a question first." }),
  edit_unfinished: () => ({ code: "invalid_input", did: "That question was not edited", why: "only a finished question in this conversation can be", next: "Wait for its answer, or ask a new one." }),
  retry_not_failed: () => ({ code: "invalid_input", did: "Nothing was tried again", why: "only a turn that failed can be retried", next: "Ask it again instead." }),
  retry_max: (a: { tries: number }) => ({ code: "invalid_input", did: "Nothing was tried again", why: `Signet has tried this ${a.tries} times`, next: "Ask it again in your own words." }),
  retry_moved_on: () => ({ code: "invalid_input", did: "Nothing was tried again", why: "the conversation has moved on since", next: "Ask it again." }),
  // Keep going on a paused turn carries the same turn on.
  continue_not_paused: () => ({ code: "invalid_input", did: "Nothing was continued", why: "that answer is not paused", next: "Ask again from the box." }),
  continue_moved_on: () => ({ code: "invalid_input", did: "Nothing was continued", why: "the conversation moved on since", next: "Ask the question again." }),
  undo_running: () => ({ code: "invalid_input", did: "Nothing was undone", why: "this turn is still running", next: "Stop it first, then undo it." }),
  undo_drafting: () => ({ code: "invalid_input", did: "Nothing was undone", why: "Draft all is still running", next: "Stop it first, then undo it." }),
  // A read of the RFP again, or of the library, started on the turn is still writing; neither stops part way.
  undo_run_going: () => ({ code: "invalid_input", did: "Nothing was undone", why: "a run this turn started is still going", next: "Undo it once that finishes." }),
  undo_nothing_left: () => ({ code: "moved_on", did: "Nothing was undone", why: "nothing from this turn is left to undo", next: "What it changed is already back as it was." }),
  undo_all_kept: () => ({ code: "moved_on", did: "Nothing was undone", why: "nothing this turn changed can be undone from here", next: "Each change below says why. Change it on its page instead." }),
  // D-568: an agent's undo_call, Undo for one of its own calls.
  call_missing: () => ({ code: "not_allowed", did: "Nothing was undone", why: "that call is not one of this agent's, or it changed nothing", next: "Use the id the act returned." }),
  call_was_undo: () => ({ code: "invalid_input", did: "Nothing was undone", why: "that call was an Undo", next: "Run the act again to make the change again." }),
  call_reads_only: () => ({ code: "not_allowed", did: "Nothing was undone", why: "the person this key works for cannot change anything now", next: "A writer can change it on its page." }),
  call_drafting: () => ({ code: "invalid_input", did: "Nothing was undone", why: "the drafting this call started is still running", next: "Stop it first, then undo it." }),
  call_run_going: () => ({ code: "invalid_input", did: "Nothing was undone", why: "a run this call started is still going", next: "Undo it once that finishes." }),
  call_nothing_left: () => ({ code: "moved_on", did: "Nothing was undone", why: "nothing from this call is left to undo", next: "What it changed is already back as it was." }),
  call_all_kept: () => ({ code: "moved_on", did: "Nothing was undone", why: "nothing this call changed can be undone from here", next: "Each change below says why. A writer can change it on its page." }),

  // Slice C (Package, Submission, Decision): an act that would change nothing, and a background step's state.
  act_no_change: (a: { what: string }) => ({ code: "invalid_input", did: "Nothing was changed", why: `${a.what.replace(/^./, (c) => c.toLowerCase())} already reads that way`, next: "Say what should be different." }),
  step_running: (a: { step: string }) => ({ code: "invalid_input", did: "Nothing was started", why: `${a.step.replace(/^The /, "the ")} is already running`, next: "Its result shows on the RFP when it is back." }),
  step_not_stopped: () => ({ code: "invalid_input", did: "Nothing was changed", why: "no step is stopped on this RFP's status line", next: "The status line shows what is running now." }),

  // Ask's tables kept on Insights (D-191)
  insight_full: (a: { max: number }) => ({ code: "invalid_input", did: "That table was not added", why: `Insights holds ${a.max} of your tables`, next: "Remove one first." }),
  insight_unshown: (a: { says: string }) => ({ code: "invalid_input", did: "That table was not added", why: "its page cannot show it now", next: a.says }),
  insight_missing: () => ({ code: "not_allowed", did: "That table was not removed", why: "it is not one of yours, or it is already gone", next: "Open Insights again to see your tables." }),
  // D-218: a file attached in Ask that isn't the person's, or whose bytes are gone, reads alike.
  ask_file_missing: () => ({ code: "invalid_input", did: "That file was not added", why: "it is not one of the files you attached in Ask", next: "Attach it again, then ask once more." }),
  insight_kept: (a: { title: string }) => ({ code: "invalid_input", did: "That table was not added again", why: `it is already on your Insights as ${a.title}`, next: "Open Insights, Mine, to see it." }),
  // D-215: notes for Ask. D-223: in a conversation that read outside text, only everyone's refuse.
  ask_note_words: (a: { did: string; why: string }) => ({ code: "invalid_input", did: a.did, why: a.why, next: "Write it as one short line, then try again." }),
  ask_note_same: (a: { did: string; for: string; group: string }) => ({ code: "invalid_input", did: a.did, why: `Signet already has that note ${a.for}`, next: `Open Settings, ${a.group}, to see it.` }),
  ask_notes_full: (a: { max: number; for: string; group: string }) => ({ code: "invalid_input", did: "That note was not kept", why: `Signet keeps ${a.max} notes ${a.for}`, next: `Remove one in Settings, ${a.group}, first.` }),
  ask_note_missing: () => ({ code: "not_allowed", did: "That note was not changed", why: "it is not one of your notes or the team's, or it is already gone", next: "Open Settings to see the notes Signet reads." }),
  ask_note_outside: (a: { did: string }) => ({
    code: "not_allowed",
    did: a.did,
    why: "this conversation read text from outside TSI, so Signet does not change notes for everyone here",
    next: "Add or change it yourself in Settings, Everyone's notes for Signet.",
  }),

  feedback_empty: () => ({ code: "invalid_input", did: "That feedback was not sent", why: "it has no words", next: "Say what is wrong or what you would like, then send it." }),
  feedback_long: (a: { max: number }) => ({ code: "invalid_input", did: "That was not sent", why: `feedback is ${a.max.toLocaleString("en-US")} characters at most`, next: "Say it shorter, or send it as two notes." }),
  feedback_picture: () => ({ code: "invalid_input", did: "That feedback was not sent", why: `the screenshot is not a PNG or JPEG of ${PICTURE_MAX_MB} MB or less`, next: "Take the screenshot again, or send the note without it." }),
  feedback_missing: () => ({ code: "not_allowed", did: "Nothing was done", why: "that feedback is not yours to answer, or it no longer exists", next: "Open My feedback to see your notes." }),
  feedback_today: (a: { max: number }) => ({ code: "invalid_input", did: "That feedback was not sent", why: `one person sends ${a.max} notes a day at most`, next: "Send the rest tomorrow, or put them in one note." }),

  ask_off: () => ({ code: "not_allowed", machine: "Ask is not on here." }),
  ask_acts_route_off: () => ({ code: "not_allowed", machine: "Signet cannot act here." }),
  as_json: (a: { what: string }) => ({ code: "invalid_input", machine: `Send the ${a.what} as JSON.` }),
  request_shape: (a: { says: string }) => ({ code: "invalid_input", machine: a.says }),
  turn_needs_path: () => ({ code: "invalid_input", machine: "A turn says which page the person is on." }),
  workflow_unknown: () => ({ code: "invalid_input", machine: "A workflow is one the \"/\" menu offers this person on this page, and its message is its words exactly." }),
  conversation_needs_rfp: () => ({ code: "invalid_input", machine: "A conversation about an RFP names the RFP." }),
  conversation_rfp_missing: () => ({ code: "invalid_input", machine: "That RFP cannot be found." }),
  conversation_one_rfp: () => ({ code: "invalid_input", machine: "Only a conversation about one RFP is filed under it." }),
  page_path: () => ({ code: "invalid_input", machine: "Name a page in the app by its path, such as /rfps/…/plan." }),
  page_unread: (a: { path: string }) => ({ code: "invalid_input", machine: `Signet cannot read ${a.path} yet.` }),
  page_missing: (a: { path: string }) => ({ code: "invalid_input", machine: `There is no such page: ${a.path}.` }),
  // A pinned record that's forged, missing or not the person's to see reads the same.
  item_unread: () => ({ code: "invalid_input", machine: "Not found or not yours to see." }),
  // D-191: only a table Ask drew, from the person's own turn, is added; the client names the call, never the question.
  insight_not_table: () => ({ code: "invalid_input", machine: "Only a table Signet drew can be added to Insights." }),
} satisfies Record<string, (...args: never[]) => Entry>;

export type RefusalKey = keyof typeof REFUSALS;
type ArgsOf<K extends RefusalKey> = Parameters<(typeof REFUSALS)[K]>;

/** Why a person's own allowance ran out and when it comes back: a super admin's is for a day, everyone else's for the week (D-207). */
const ownAllowance = (period?: "day" | "week") => (period === "day" ? NOTES.over_allowance_day : NOTES.over_allowance);

/** An entry as the one sentence a person reads. */
export function sentence(entry: Entry): string {
  return "machine" in entry ? entry.machine : `${entry.did}: ${entry.why}. ${entry.next}`;
}

/**
 * The panel's other app sentences in the same shape, with no refusal code: a turn that is busy, and
 * how a failed turn ended (`ask/turn.ts` `plain()`). Never the provider's name, a dollar figure or an
 * error's own message.
 */
export const NOTES = {
  busy_answering: { did: "Nothing was sent", why: "Signet is still answering in this conversation", next: "Wait for it, or stop it." },
  /** Retry or Keep going pressed on a turn that is already running: which press started it can't be told from its row. */
  busy_working: { did: "Nothing was done", why: "Signet is still working on this answer", next: "Wait for it, or stop it." },
  busy_retrying: { did: "Nothing was tried again", why: "Signet is already trying this again", next: "Wait for its answer." },
  busy_continuing: { did: "Nothing was continued", why: "Signet is already carrying this on", next: "Wait for its answer." },
  over_allowance: { did: "Signet is paused", why: "your AI allowance for this week is used up", next: "It starts again on Monday." },
  /** A super admin's allowance is for a day (D-207). */
  over_allowance_day: { did: "Signet is paused", why: "your AI allowance for today is used up", next: "It starts again tomorrow." },
  spend_pool: { did: "Signet stopped", why: "the team's AI allowance for this week is used up", next: "Settings › System shows the week's spend; the allowance is set by policy." },
  spend_people: { did: "Signet stopped", why: "the share of this week's AI allowance for people is used up", next: "Settings › System shows the week's spend; the allowance is set by policy." },
  provider_key: { did: "Signet stopped", why: "the AI provider turned the request away", next: "A super admin can check its key on Settings › System." },
  provider_busy: { did: "Signet stopped", why: "the AI provider is busy", next: "Try again in a minute." },
  provider_down: { did: "Signet stopped", why: "the AI provider did not answer", next: "Try again in a minute." },
  provider_refused: { did: "Signet stopped", why: "the AI provider refused this request", next: "Try again, or ask it in other words." },
  tool_misused: { did: "Signet stopped", why: "it called a tool the wrong way", next: "Try again, or ask it in other words." },
  no_answer: { did: "Signet stopped", why: "it gave no answer", next: "Try again, or ask it in other words." },
  app_error: { did: "Signet stopped", why: "something went wrong in the app", next: "Try again, and tell a super admin if it keeps happening." },
} satisfies Record<string, Omit<Shaped, "code">>;

/** One of the panel's notes as the sentence a person reads. */
export const note = (key: keyof typeof NOTES): string => `${NOTES[key].did}: ${NOTES[key].why}. ${NOTES[key].next}`;

/** The refusal for a situation, in the one shape (`refuse`), with the table's sentence. */
export function refusal<K extends RefusalKey>(key: K, ...args: ArgsOf<K>): ActionRefusal {
  const entry = (REFUSALS[key] as (...a: ArgsOf<K>) => Entry)(...args);
  return refuse(entry.code, sentence(entry));
}

/** A closed RFP's refusal: the one wording, wherever an act on one is refused (`checkAction`, Decision's own checks). */
export const closedRefusal = (state: string | null | undefined) => refusal("closed", { state });
