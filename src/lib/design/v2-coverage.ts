/**
 * Which pages wear the D-206 visual system (DESIGN.md), and what is still drawn the older way.
 * Every page under src/app is listed: "v2" when it is done, "redirect" when it draws nothing, or the
 * wave that moves it. `v2-coverage.test.ts` holds the tree to this file: a new page has to be listed,
 * a page marked "v2" may not appear in a baseline below, and a baseline can only shrink (an entry
 * whose file no longer needs it fails until it is taken off).
 *
 * The waves, most-used first: 1 Triage and Plan, and the stage pages that share their sections (done); 2 Draft (done); 3 Review, Q&A, Word changes and Activity (done);
 * 4 the places: Today, RFPs, Intake, the Library, People and Insights (done);
 * 5 Settings and the pages people outside the team see (done). Every page is on v2, so a new page is
 * listed as "v2" and every baseline below only ever stays empty or shrinks.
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
  "rfps/[rfp_id]/drafting": "v2",
  "rfps/[rfp_id]/drafting/document": "v2",
  "rfps/[rfp_id]/drafting/changes": "v2",
  "rfps/[rfp_id]/drafting/proposal": "v2",
  "rfps/[rfp_id]/review/final-qa": "v2",
  "rfps/[rfp_id]/export": "v2",
  "rfps/[rfp_id]/submission": "v2",
  "rfps/[rfp_id]/submission/debrief": "v2",
  // The workbenches: a full-bleed table and its detail pane, no cards (DESIGN.md, D-206 Elevation).
  "rfps/[rfp_id]/requirements": "v2",
  "rfps/[rfp_id]/extraction": "v2",
  "rfps/[rfp_id]/drafting/library": "v2",
  "rfps/[rfp_id]/drafting/registry": "v2",

  "rfps/[rfp_id]/review": "v2",
  "rfps/[rfp_id]/review/approve": "v2",
  "rfps/[rfp_id]/qa": "v2",
  "rfps/[rfp_id]/export/changes/[import_id]": "v2",
  "rfps/[rfp_id]/exhibits": "v2",
  "rfps/[rfp_id]/timeline": "v2",

  today: "v2",
  rfps: "v2",
  intake: "v2",
  "intake/[intake_event_id]": "v2",
  content: "v2",
  "content/[id]": "v2",
  "content/[id]/compare/[other]": "v2",
  "content/review": "v2",
  "content/inbox": "v2",
  "content/facts": "v2",
  "content/owners": "v2",
  "content/search": "v2",
  feedback: "v2",
  "content/changes/[import_id]": "v2",
  people: "v2",
  insights: "v2",

  settings: "v2",
  "settings/people": "v2",
  "settings/crm": "v2",
  "settings/agents": "v2",
  "settings/system": "v2",
  "settings/system/activity": "v2",
  "settings/system/ask-flags": "v2",
  "settings/system/cases": "v2",
  "settings/system/labels": "v2",
  policy: "v2",
  "r/[token]": "v2",
  "sign-in": "v2",
  "welcome/[token]": "v2",
};

/**
 * A card drawn by hand: a white, bordered, rounded box (or one with the raised shadow) that is not the
 * shared `Card` (components/tsi/card.tsx). On v2 a white box on the work panel is a card, so it is one
 * component with one header band, edge, radius and shadow.
 */
export const HAND_BUILT_CARDS: string[] = [];

/**
 * Ask's panel parts (components/ask) hold to a stricter test: any rounded box with a border, dashed or
 * not and whatever its fill, is a card there, so the act card, the always-human card and the table
 * block stay on the shared `Card` and a new part can't hand-build one. Still drawn by hand: the
 * choice Ask asks for and the Word copy it hands over.
 */
export const ASK_HAND_BUILT: string[] = ["components/ask/turn-view.tsx"];

/** A component of its own named `Card`: one card component draws every card. */
export const OWN_CARD_COMPONENTS: string[] = [];

/**
 * DESIGN.md rule 4 (v3, PR 4): the files that draw a bare `Section` or a `Well` (src/components/tsi/section.tsx). Pages
 * move to bare sections one at a time, starting with Overview; a page joins this list in the PR that moves it.
 */
export const BARE_SECTIONS: string[] = [
  "components/rfp/overview/brief.tsx",
  "components/rfp/overview/measures.tsx",
  "components/rfp/overview/next-done.tsx",
  "components/rfp/overview/noticed.tsx",
  "components/rfp/overview/run-chart.tsx",
];

/** Sections laid straight on the panel under a `SectionHeading`, where v2 puts each unit of work in a card. */
export const FLAT_SECTIONS: string[] = [];

/** A colour that is not a token in globals.css: a Tailwind palette name the theme doesn't define, or a literal in brackets. */
export const OFF_SYSTEM_COLOURS = ["components/extract/pdf-page.tsx"];

/** Elevation is `shadow-raised` or `shadow-overlay`; Tailwind's own shadows don't follow the theme. */
export const RAW_SHADOWS = ["components/extract/source-pane.tsx"];
