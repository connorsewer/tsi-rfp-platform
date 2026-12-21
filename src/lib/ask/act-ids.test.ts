import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contextInput } from "@/lib/actions/define";
import { definitions } from "@/lib/actions/registry";
import { actWay } from "./acts";

/**
 * Every id an act Ask may take asks for, other than the RFP's own, is one Ask can get:
 * a view returns it, or app_search finds it by name. Each source is checked in its file, so a view
 * that stops returning an id fails here, and so does a new act whose id nothing returns. An id that
 * comes from elsewhere is listed below with the sentence that says where. An always-human card's
 * own fields (a person picked, the evidence considered) are the person's, picked from what the card
 * offers, so only the context Ask passes is checked.
 */

type Source = { file: string; returns: RegExp };

const VIEW = "src/lib/ask/views";
const SEARCH = "src/lib/ask/tools.ts";

const SOURCES: Record<string, Source[]> = {
  required_artifact_id: [
    { file: `${VIEW}/plan.ts`, returns: /const form = \(f: FormLine\) => \(\{\s+id: f\.id,/ },
    { file: `${VIEW}/requirements.ts`, returns: /const form = \(a: ArtifactView\) => \(\{\n  id: a\.id,/ },
  ],
  task_id: [
    { file: `${VIEW}/plan.ts`, returns: /tasks: p\.tasks\.map\(\(t\) => \(\{ id: t\.task_id,/ },
    { file: SEARCH, returns: /tasks: found\.tasks,/ },
  ],
  owner_id: [
    { file: `${VIEW}/plan.ts`, returns: /team: p\.roster\.map\(\(r\) => \(\{ id: r\.id,/ },
    { file: SEARCH, returns: /people: peopleNamed\(ctx\.db, query\),/ },
  ],
  milestone_id: [
    { file: `${VIEW}/plan.ts`, returns: /milestones: p\.milestones\.map\(\(m\) => \(\{ id: m\.milestone_id,/ },
    { file: SEARCH, returns: /milestones: found\.milestones,/ },
  ],
  // The Document view names a section by its number; app_search gives the id the section acts take.
  section_id: [{ file: SEARCH, returns: /sections: found\.sections,/ }],
  change_id: [{ file: `${VIEW}/library-changes.ts`, returns: /id: c\.change_id,/ }],
  content_item_id: [
    { file: `${VIEW}/library-entry.ts`, returns: /id: item\.content_item_id,/ },
    { file: SEARCH, returns: /library: r\.library\.map\(entry\(null\)\),/ },
    { file: `${VIEW}/requirements.ts`, returns: /library_has: a\.suggestion \? \{ entry: a\.suggestion\.content_item_id,/ },
  ],
  content_item_ids: [
    { file: `${VIEW}/requirements.ts`, returns: /attached: a\.personnel\.attached\.map\(\(f\) => \(\{ entry: f\.content_item_id,/ },
    { file: `${VIEW}/requirements.ts`, returns: /on_file: a\.personnel\.proposals\.map\(\(p\) => \(\{ entry: p\.content_item_id,/ },
  ],
  // D-222: an RFP's exhibit and its versions, as Exhibits lists them.
  exhibit_id: [{ file: `${VIEW}/exhibits.ts`, returns: /exhibit_id: e\.exhibit_id,/ }],
  version_id: [{ file: `${VIEW}/exhibits.ts`, returns: /versions: versionsOf\(db, e\.exhibit_id\)\.map\(\(v\) => \(\{ id: v\.version_id,/ }],
  fact_id: [{ file: `${VIEW}/library-facts.ts`, returns: /id: r\.fact_id,/ }],
  fact_ids: [{ file: `${VIEW}/library-facts.ts`, returns: /id: r\.fact_id,/ }],
  // The Fields view lists each field by the id fieldsView gives it, the extracted field's own.
  extracted_field_id: [
    { file: `${VIEW}/fields.ts`, returns: /const field = \(f: FieldView\) => \{\n      const value = f\.confirmed \?\? f\.normalized \?\? f\.extracted;\n      return \{\n        id: f\.id,/ },
    { file: "src/lib/extract/fields-view.ts", returns: /id: f\.extracted_field_id,/ },
  ],
  // The library's Inbox and Experts tab.
  candidate_id: [{ file: `${VIEW}/library-inbox.ts`, returns: /answers: open\.slice\(0, LIST_MAX\)\.map\(\(c\) => \{\n        const w = wordsOf\(c\);\n        return \{\n          id: c\.id,/ }],
  proposal_id: [{ file: `${VIEW}/library-inbox.ts`, returns: /edits: proposals\.map\(\(p\) => \(\{\n          id: p\.id,/ }],
  request_id: [{ file: `${VIEW}/agents.ts`, returns: /id: r\.request_id,/ }],
  requirement_id: [
    { file: SEARCH, returns: /const questions = r\.requirements\.map\(entry\("buyer_file"\)\);[^]*?questions: questions\.map\(/ },
    { file: `${VIEW}/requirements.ts`, returns: /function row\(r: RequirementView, lines: Lines, groupOf: GroupOf\) \{[^]*?return \{\n    id: r\.id,/ },
    // D-352: a removed row, to put back.
    { file: `${VIEW}/requirements.ts`, returns: /removed: data\.removed\.map\(\(r\) => \(\{ id: r\.id,/ },
  ],
  // D-567: an answer is a question row on Requirements.
  answer_id: [{ file: `${VIEW}/requirements.ts`, returns: /function row\(r: RequirementView, lines: Lines, groupOf: GroupOf\) \{[^]*?return \{\n    id: r\.id,/ }],
  // A file on Files and checks, and an addendum to check, by the id the page lists it under.
  package_item_id: [
    { file: `${VIEW}/package.ts`, returns: /files: p\.items\.map\(\(i\) => \{[^]*?return \{\n          id: i\.package_item_id,/ },
    { file: `${VIEW}/package.ts`, returns: /addenda_to_check: p\.addenda\.map\(\(a\) => \(\{\n        id: a\.package_item_id,/ },
  ],
  // A gate to propose a fact on, by the id the opened row's gate carries (D-194 3e).
  gate_id: [{ file: `${VIEW}/requirements.ts`, returns: /gate: g\n      \? \{\n          id: g\.gate_id,/ }],
  // P2b-2: several gates marked together, by the ids the opened rows' gates carry.
  gate_ids: [{ file: `${VIEW}/requirements.ts`, returns: /gate: g\n      \? \{\n          id: g\.gate_id,/ }],
  // A debrief to correct, by the id Debrief lists it under.
  debrief_id: [{ file: `${VIEW}/debrief.ts`, returns: /debriefs: p\.all\.map\(\(d\) => \(\{ id: d\.debrief_id,/ }],
  // Several rows at once, as the Requirements list returns them.
  requirement_ids: [{ file: `${VIEW}/requirements.ts`, returns: /rows: matches\.map\(\(r\) => row\(r, lines, groupOf\)\)/ }],
  // The row after it in the Requirements list, as the list returns it.
  next_id: [{ file: `${VIEW}/requirements.ts`, returns: /rows: matches\.map\(\(r\) => row\(r, lines, groupOf\)\)/ }],
  // A fact's keepers are named on Facts; their ids come from the People list, as an owner's do.
  backup_id: [{ file: SEARCH, returns: /people: peopleNamed\(ctx\.db, query\),/ }],
  // A figure the library proposes as a fact is named by its key on Facts and the registry.
  key: [
    { file: `${VIEW}/library-facts.ts`, returns: /library_proposes: factProposals\(db\)\.map\(\(p\) => \(\{\n        key: p\.key,/ },
    { file: `${VIEW}/registry.ts`, returns: /library_proposes: factProposals\(db\)\.map\(\(p\) => \(\{\n        key: p\.key,/ },
    // A suggested question for the buyer, and an answer an addendum gives, are named by their key on Q&A.
    { file: `${VIEW}/qa.ts`, returns: /suggested: suggestions\.open\.map\(\(s\) => \(\{ key: s\.key,/ },
    { file: `${VIEW}/qa.ts`, returns: /answers_in_the_addenda: p\.fromAddenda\.map\(\(a\) => \(\{\n        key: a\.key,/ },
  ],
  buyer_question_id: [{ file: `${VIEW}/qa.ts`, returns: /const question = \(q: BuyerQuestionRow\) => \(\{\n      id: q\.buyer_question_id,/ }],
  sme_question_id: [
    { file: `${VIEW}/expert-questions.ts`, returns: /questions: shown\.map\(\(r\) => \(\{ id: r\.id,/ },
    { file: `${VIEW}/expert-questions.ts`, returns: /function openQuestion\([^]*?return \{\n    id: r\.id,/ },
  ],
  // Signet Lite B5 and B6: expert questions the page showed, the same ids the expert questions view returns.
  sme_question_ids: [{ file: `${VIEW}/expert-questions.ts`, returns: /questions: shown\.map\(\(r\) => \(\{ id: r\.id,/ }],
  // An RFP's lead and writers, and the person an expert-directory act names, come from the People list.
  lead_id: [{ file: SEARCH, returns: /people: peopleNamed\(ctx\.db, query\),/ }],
  writer_id: [{ file: SEARCH, returns: /people: peopleNamed\(ctx\.db, query\),/ }],
  proposal_writer_ids: [{ file: SEARCH, returns: /people: peopleNamed\(ctx\.db, query\),/ }],
  person_id: [
    { file: SEARCH, returns: /people: peopleNamed\(ctx\.db, query\),/ },
    // The expert map's suggested owners, on Library › Experts.
    { file: `${VIEW}/library-owners.ts`, returns: /experts: s\.groups\.map\(\(g\) => \(\{ person_id: g\.person_id,/ },
  ],
  // D-409. A department's open items, on its page.
  department_ask_id: [{ file: `${VIEW}/department.ts`, returns: /open_items: items\.map\(\(it\) => \(\{\n        department_ask_id: it\.department_ask_id,/ }],
  to_department_id: [{ file: `${VIEW}/department.ts`, returns: /can_move_to: activeDepartments\(db\)\.filter\(\(x\) => x\.department_id !== d\.department_id\)\.map\(\(x\) => \(\{ department_id: x\.department_id,/ }],
  // D-408. People's departments.
  department_id: [{ file: `${VIEW}/people.ts`, returns: /departments: departmentsView\(db\)\.map\(\(d\) => \(\{\n        department_id: d\.department_id,/ }],
  intake_event_id: [{ file: `${VIEW}/intake.ts`, returns: /items: rows[^]*?return \{\n            id: r\.id,/ }],
  // The always-human card: who a link goes to comes from the People list, as an owner does.
  reviewer_person_id: [{ file: SEARCH, returns: /people: peopleNamed\(ctx\.db, query\),/ }],
  fallback_person_id: [{ file: SEARCH, returns: /people: peopleNamed\(ctx\.db, query\),/ }],
  sme_person_id: [{ file: SEARCH, returns: /people: peopleNamed\(ctx\.db, query\),/ }],
  // A link to withdraw: Review lists an answer's, the go/no-go summary its own.
  review_id: [
    { file: `${VIEW}/expert-questions.ts`, returns: /review_links: linkRows\.map\(\(r\) => \(\{\n        id: r\.review_id,/ },
    { file: `${VIEW}/go-no-go.ts`, returns: /links: goNoGoLinks\(db, params\.rfp_id\)\.map\(\(l\) => \(\{ id: l\.review_id,/ },
  ],
  // The answer's version a review link opens, as Draft's open answer gives it.
  response_item_id: [{ file: `${VIEW}/answers.ts`, returns: /response_item_id: item\.response_item_id,/ }],
  // The package a pursue decision is recorded from, as Decision gives it.
  decision_package_id: [{ file: `${VIEW}/decision.ts`, returns: /package: pkg && \{\n        id: pkg\.decision_package_id,/ }],
  // The newer entry a library entry is retired as replaced by, found by its words.
  replacement_id: [
    { file: SEARCH, returns: /library: r\.library\.map\(entry\(null\)\),/ },
    { file: `${VIEW}/library-search.ts`, returns: /entries: result\.hits\.map\(\(h\) => \(\{ id: h\.content_item_id,/ },
  ],
  // D-589: library entries a rewrite draws on, as library_search and a Library entry give them.
  entry_ids: [
    { file: SEARCH, returns: /searchContent\(ctx\.db, \{ query, usableOnly: true, limit, mode: "library", now: now\(\) \}\)\.map\(\(h\) => \(\{\n\s+id: h\.content_item_id,/ },
    { file: `${VIEW}/library-entry.ts`, returns: /id: item\.content_item_id,/ },
  ],
  // D-211: a comment thread and each comment in it, as Answers' open question gives them; who it is for, from the People list.
  thread_id: [{ file: `${VIEW}/answers.ts`, returns: /\.map\(\(t\) => \(\{\n      thread_id: t\.thread_id,/ }],
  comment_id: [{ file: `${VIEW}/answers.ts`, returns: /comments: t\.comments\.map\(\(c\) => \(\{ comment_id: c\.comment_id,/ }],
  for_person_id: [{ file: SEARCH, returns: /people: peopleNamed\(ctx\.db, query\),/ }],
  buyer_question_ids: [{ file: `${VIEW}/qa.ts`, returns: /const question = \(q: BuyerQuestionRow\) => \(\{\n      id: q\.buyer_question_id,/ }],
  // D-217: a table the person kept, as Insights, Mine, lists it.
  table_id: [{ file: `${VIEW}/insights.ts`, returns: /tables: kept\.map\(\(t\) => \(\{ table_id: t\.table_id,/ }],
  // D-215: a note for Signet, as Settings lists the person's own and everyone's.
  view_id: [{ file: `${VIEW}/library.ts`, returns: /saved_views: listViews\(db\)\.map\(\(v\) => \(\{ view_id: v\.id,/ }],
  assignee_id: [{ file: SEARCH, returns: /people: peopleNamed\(ctx\.db, query\),/ }],
  expert_document_id: [{ file: `${VIEW}/requirements.ts`, returns: /sent_to_experts: sent\.map\(\(d\) => \(\{\n          id: d\.document\.expert_document_id,/ }],
  heading_requirement_id: [{ file: `${VIEW}/requirements.ts`, returns: /if \(r\.kind === "heading"\) return \{ id: r\.id, heading:/ }],
  // D-298: the heading the compliance matrix prints after, and a matrix row's link, as the matrix lists it.
  after_requirement_id: [{ file: `${VIEW}/requirements.ts`, returns: /if \(r\.kind === "heading"\) return \{ id: r\.id, heading:/ }],
  link_id: [{ file: `${VIEW}/matrix.ts`, returns: /links: r\.links\.map\(\(l\) => \(\{ link_id: l\.link_id,/ }],
  // D-337b2: files a writer added on an open expert question, as Expert questions' open question lists them.
  expert_file_read_ids: [{ file: `${VIEW}/expert-questions.ts`, returns: /files: w\.files\.map\(\(f\) => \(\{ expert_file_read_id: f\.id,/ }],
  expert_file_read_id: [{ file: `${VIEW}/expert-questions.ts`, returns: /sent_files: r\.fromFile\.files\.map\(\(f\) => \(\{ expert_file_read_id: f\.id,/ }],
  // D-349: a passage a file's read left off the list, as Requirements' not_listed gives it.
  passage_id: [{ file: `${VIEW}/requirements.ts`, returns: /passages: shown\.map\(\(p\) => \(\{ id: p\.passage_id,/ }],
  note_id: [{ file: `${VIEW}/settings.ts`, returns: /const line = \(\{ note_id, text \}: \{ note_id: string; text: string \}\) => \(\{ note_id, text \}\);/ }],
};

/** Ids an act takes that no view or search returns, each with where it comes from instead. */
const ELSEWHERE: Record<string, string> = {
  word_id: "A writer's words are a source an answer cites (writer_word_...), named in the answer's sources on the Draft page and in get_answer (D-591).",
  keep_rfp_id: "An RFP's id from the RFP list (rfp_id); the close refuses one the header's Close form would not offer and names those it would, with their ids (D-568).",
  scope_id: "A fact value's scope is an RFP's id or a line of business, both read on Facts beside the value.",
  to: "Only a person picked with @ in the person's own message (S2d-3); a found or read id is refused.",
  crm_record_id: "The CRM sync preview on Settings › CRM sends it; Ask sends null and names the deleted RFP in deleted_rfp_name.",
  zoho_record_id: "Today's button sends it; Ask sends null, which takes the RFP's one open \"same RFP?\" question, named on the RFP's page.",
  job_id: "Only the status line's own buttons send it; Ask leaves it out and the act takes the step stopped on the line (slice C).",
  // The CRM's own ids, never the app's: only the RFP page's CRM preview lists them.
  crm_account_id: "The RFP page's CRM preview lists the buyer's accounts; Ask sends null and names a new account, or says to pick one there.",
  crm_contact_id: "The RFP page's CRM preview lists the account's contacts; Ask sends null and gives a new contact's name, or says to pick one there.",
  crm_owner_id: "A CRM user, picked in the RFP page's CRM preview; Ask sends null and the CRM's default owner takes it.",
  crm_lead_id: "A CRM user, picked in the RFP page's CRM preview; Ask sends null and the record has no RFP lead.",
  // D-217: the keep names the turn; the act finds it in the person's own conversation.
  turn_id: "The turn a table was drawn in is found from the keep ask_show gave it; Ask sends null.",
  // D-218: only the person's own message names a file, and anyone else's reads as missing.
  file_id: "A file the person attached to their own message, named there by its file_id (D-218).",
  file_ids: "Files the person attached to their own message, each named there by its file_id (D-218).",
  // D-226 step 5: the batch card sends the answers it showed; Ask's card holds its batch by the preview's digest.
  // D-572: the Receipt card sends it; Ask takes the RFP's newest receipt.
  receipt_id: "The Checklist page's Receipt card sends it; Ask sends null and the act takes the RFP's newest receipt, or the one taken back last.",
  response_item_ids: "Only From RFPs' batch card sends the answers it showed; Ask sends null and its card's preview holds the batch.",
  // D-379: an Apply's result hands it back, and the toast's Undo sends it.
  batch_id: "fact_wording_apply's result returns it, and the page's Undo sends it; Ask takes it only from an Apply in the same conversation.",
};

const idFields = () =>
  definitions()
    .filter((d) => actWay(d) !== null)
    .flatMap((d) => {
      const shape = (contextInput(d) as unknown as { shape?: Record<string, unknown> }).shape ?? {};
      return Object.keys(shape)
        .filter((k) => k !== "rfp_id" && (/_ids?$/.test(k) || k === "to" || k === "key"))
        .map((field) => ({ act: d.name, field }));
    });

describe("every id an Ask act takes is one Ask can get", () => {
  it("finds id fields to check", () => {
    expect(idFields().length).toBeGreaterThan(10);
  });

  it.each(idFields())("$act's $field is returned by a view or app_search, or says where it comes from", ({ field }) => {
    if (ELSEWHERE[field]) return;
    expect(SOURCES[field], `${field}: no view or search returns it. Add one, or list it in ELSEWHERE with where it comes from.`).toBeDefined();
  });

  it.each(Object.entries(SOURCES))("%s's sources still return it", (_, sources) => {
    for (const s of sources) expect(readFileSync(s.file, "utf8")).toMatch(s.returns);
  });

  it("lists no source or exception for an id no act takes", () => {
    const used = new Set(idFields().map((f) => f.field));
    expect([...Object.keys(SOURCES), ...Object.keys(ELSEWHERE)].filter((k) => !used.has(k))).toEqual([]);
  });
});
