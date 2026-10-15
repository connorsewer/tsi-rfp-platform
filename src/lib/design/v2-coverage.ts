/**
 * Which pages wear the D-206 visual system (DESIGN.md), and what is still drawn the older way.
 * Every page under src/app is listed: "v2" when it is done, "redirect" when it draws nothing, or the
 * wave that moves it. `v2-coverage.test.ts` holds the tree to this file: a new page has to be listed,
 * a page marked "v2" may not appear in a baseline below, and a baseline can only shrink (an entry
 * whose file no longer needs it fails until it is taken off).
 *
 * The waves, most-used first: 1 Triage and Plan, and the stage pages that share their sections (done); 2 Draft; 3 Review, Submit, Debrief and Activity;
 * 4 the places (Today's detail pane, RFPs, Intake, the Library's lists, People, Insights);
 * 5 Settings and the pages people outside the team see.
 */
export type Coverage = "v2" | "redirect" | 1 | 2 | 3 | 4 | 5;

/** A page's route, as its folder under src/app ("" is the root). */
export const PAGE_COVERAGE: Record<string, Coverage> = {
  "": "redirect",
  work: "redirect",
  "rfps/[rfp_id]": "redirect",

  "rfps/[rfp_id]/overview": "v2",
  "rfps/[rfp_id]/decision": "v2",
  "rfps/[rfp_id]/decision/summary": "v2",
  "rfps/[rfp_id]/plan": "v2",
  "rfps/[rfp_id]/package": "v2",
  "rfps/[rfp_id]/drafting/proposal": "v2",
  "rfps/[rfp_id]/review/final-qa": "v2",
  "rfps/[rfp_id]/export": "v2",
  "rfps/[rfp_id]/submission": "v2",
  "rfps/[rfp_id]/submission/debrief": "v2",
  // The workbenches: a full-bleed table and its detail pane, no cards (DESIGN.md, D-206 Elevation).
  "rfps/[rfp_id]/requirements": "v2",
  "rfps/[rfp_id]/extraction": "v2",

  "rfps/[rfp_id]/drafting": 2,
  "rfps/[rfp_id]/drafting/document": 2,
  "rfps/[rfp_id]/drafting/library": 2,
  "rfps/[rfp_id]/drafting/registry": 2,
  "rfps/[rfp_id]/drafting/changes": 2,

  "rfps/[rfp_id]/review": 3,
  "rfps/[rfp_id]/review/approve": 3,
  "rfps/[rfp_id]/qa": 3,
  "rfps/[rfp_id]/export/changes/[import_id]": 3,
  "rfps/[rfp_id]/timeline": 3,

  today: 4,
  rfps: 4,
  intake: 4,
  "intake/[intake_event_id]": 4,
  content: 4,
  // The entry and compare pages set the D-206 look but still frame a list or two by hand (History,
  // Proposed changes, the compare columns); they finish with the Library's lists.
  "content/[id]": 4,
  "content/[id]/compare/[other]": 4,
  "content/review": 4,
  "content/inbox": 4,
  "content/facts": 4,
  "content/owners": 4,
  "content/search": 4,
  "content/changes/[import_id]": 4,
  people: 4,
  insights: 4,

  settings: 5,
  "settings/people": 5,
  "settings/crm": 5,
  "settings/agents": 5,
  "settings/system": 5,
  "settings/system/activity": 5,
  "settings/system/cases": 5,
  "settings/system/labels": 5,
  policy: 5,
  "r/[token]": 5,
  "sign-in": 5,
  "welcome/[token]": 5,
};

/**
 * A card drawn by hand: a white, bordered, rounded box (or one with the raised shadow) that is not the
 * shared `Card` (components/tsi/card.tsx). On v2 a white box on the work panel is a card, so it is one
 * component with one header band, edge, radius and shadow.
 */
export const HAND_BUILT_CARDS = [
  "app/content/review/page.tsx",
  "app/r/[token]/entry-view.tsx",
  "app/r/[token]/frame.tsx",
  "app/r/[token]/intake-route-view.tsx",
  "app/r/[token]/loading.tsx",
  "app/r/[token]/page.tsx",
  "app/rfps/[rfp_id]/drafting/page.tsx",
  "app/rfps/[rfp_id]/export/changes/[import_id]/page.tsx",
  "components/agents/agent-request-card.tsx",
  "components/export/changes-review.tsx",
  "components/library/ask.tsx",
  "components/library/compare-view.tsx",
  "components/library/detail/content-editor.tsx",
  "components/library/detail/panels.tsx",
  "components/library/fact-edits.tsx",
  "components/library/inbox-review.tsx",
  "components/library/owner-suggestions.tsx",
  "components/library/repeated-edits.tsx",
  "components/review-link/link-comments.tsx",
  "components/shell/guide-dialog.tsx",
  "components/today/queue.tsx",
  "components/write/answer-acts.tsx",
  "components/write/answer-sections.tsx",
  "components/write/document-view.tsx",
];

/** A component of its own named `Card`: one card component draws every card. */
export const OWN_CARD_COMPONENTS = ["components/insights/parts.tsx"];

/** Sections laid straight on the panel under a `SectionHeading`, where v2 puts each unit of work in a card. */
export const FLAT_SECTIONS = [
  "app/content/owners/page.tsx",
  "app/rfps/[rfp_id]/export/changes/[import_id]/page.tsx",
  "app/settings/people/page.tsx",
  "app/settings/system/page.tsx",
  "components/qa/buyer-qa-view.tsx",
  "components/write/review-links-panel.tsx",
];

/** A colour that is not a token in globals.css: a Tailwind palette name the theme doesn't define, or a literal in brackets. */
export const OFF_SYSTEM_COLOURS = ["components/extract/pdf-page.tsx"];

/** Elevation is `shadow-raised` or `shadow-overlay`; Tailwind's own shadows don't follow the theme. */
export const RAW_SHADOWS = ["components/extract/source-pane.tsx"];
