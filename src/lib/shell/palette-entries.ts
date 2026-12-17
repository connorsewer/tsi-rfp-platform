import { locate, RFP_VIEWS, shownStages } from "@/lib/rfp/stages";
import { RFP_INSTEAD, teamPageInstead } from "@/lib/shell/team-features";
import { LIBRARY_PAGES, NAV_PLACES, SEGMENT_LABELS } from "@/lib/shell/nav";
import { asksHow, helpTopics, helpWords, matchHelp, type HelpTopic } from "@/lib/tour/help";
import { TOUR_CHAPTERS, TOUR_START } from "@/lib/tour/steps";
import { withGuide } from "@/lib/tour/guide";

/** The client-side half of ⌘K: pure, so the palette can import it without the db. */

export interface PaletteEntry {
  id: string;
  label: string;
  /** A second line or trailing detail: issuer, requirement label, trust. */
  detail?: string;
  href: string;
}


/** Rail pages, plus the current RFP's stages when the path is inside one. D-619: with the team features off, none of theirs. */
export function goToEntries(pathname: string, team = true): PaletteEntry[] {
  const pages = [...NAV_PLACES, ...LIBRARY_PAGES].map((i): PaletteEntry => ({ id: `go:${i.href}`, label: i.label, href: i.href }));
  // The Settings views besides Team (settings-nav.tsx SETTINGS_VIEWS), so "crm" and "agents" find a page.
  const settings = [
    { href: "/policy", label: "Policy" },
    { href: "/settings/agents", label: "Agents" },
    { href: "/settings/crm", label: "CRM import" },
    { href: "/settings/system", label: "System: models, keys, spend" },
  ].map((i): PaletteEntry => ({ id: `go:${i.href}`, label: i.label, detail: "Settings", href: i.href }));
  const rfpId = /^\/rfps\/([^/]+)/.exec(pathname)?.[1];
  const stages = rfpId
    ? [
        ...shownStages(team).map((s) => ({ id: `go:stage:${s.key}`, label: s.label, detail: "This RFP", href: `/rfps/${rfpId}/${s.sub[0].path}` })),
        { id: "go:stage:rfp", label: "The RFP", detail: "This RFP · files, fields, requirements", href: `/rfps/${rfpId}/${team ? "decision" : RFP_INSTEAD}?rfp=1` },
        ...RFP_VIEWS.map((v) => ({ id: `go:rfp:${v.path}`, label: v.label, detail: `This RFP · ${locate(v.path.split("/"), "", team).stage?.label}`, href: `/rfps/${rfpId}/${v.path}` })),
        // Views besides the stages. Their ids say "view", never "stage": the Review stage is go:stage:review,
        // and Expert questions sharing that id was a duplicate React key in the palette.
        { id: "go:view:overview", label: SEGMENT_LABELS.overview, detail: "This RFP · the brief, the analysis, how far along", href: `/rfps/${rfpId}/overview` },
        { id: "go:view:timeline", label: SEGMENT_LABELS.timeline, detail: "This RFP", href: `/rfps/${rfpId}/timeline` },
        { id: "go:view:experts", label: SEGMENT_LABELS.review, detail: "This RFP", href: `/rfps/${rfpId}/review` },
        { id: "go:view:registry", label: SEGMENT_LABELS.registry, detail: "This RFP", href: `/rfps/${rfpId}/drafting/registry` },
        { id: "go:view:proposal", label: "Branded proposal", detail: "This RFP · Draft", href: `/rfps/${rfpId}/drafting/proposal` },
        { id: "go:view:matrix", label: "Compliance matrix", detail: "This RFP · Draft", href: `/rfps/${rfpId}/drafting/matrix` },
      ]
    : [];
  // D-131: the tour picks up where the person left it; each chapter can be opened by name too.
  const tour = [
    { id: "go:guide", label: "How the app works", detail: "The RFP process, who does what, and where", href: withGuide(pathname, "", true) },
    { id: "go:tour", label: "Take the tour", detail: "Pick up where you left off", href: TOUR_START },
    ...TOUR_CHAPTERS.map((c) => ({ id: `go:tour:${c.key}`, label: `Tour: ${c.title}`, detail: `${c.minutes} min · ${c.blurb}`, href: `${TOUR_START}&chapter=${c.key}` })),
    { id: "go:practice:new", label: "Start the practice over", detail: "A fresh practice RFP only you see", href: "/today?practice=new" },
  ];
  return [...stages, ...pages, ...settings, ...tour].filter((e) => !teamPageInstead(e.href.split(/[?#]/)[0], team));
}

/** Case-insensitive match on every word of the query, for the client-side groups. */
export function matchesQuery(query: string, ...fields: Array<string | null | undefined>): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fields.filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

/**
 * With Ask on, the palette's one row for Ask in place of "How do I…" and
 * "Ask the app". It opens the Ask dock with the words typed as the prompt, waiting unsent; with
 * nothing typed it just opens Ask. A question to the app ("how do I…", "…?") puts it first.
 */
export function askRow(query: string): { label: string; prompt: string | undefined; first: boolean } {
  const q = query.trim();
  return { label: q ? `Ask \u201c${q}\u201d` : "Ask\u2026", prompt: q || undefined, first: !!q && asksHow(q) };
}

/** What "How do I" alone lists: the day, the whole picture, then the work in order. */
const STARTER_TOPICS = ["today", "how-it-works", "add-rfp", "draft", "approve"];

/**
 * D-134's "How do I…" in ⌘K. The topics match the words typed, cost nothing and each has its "Show me"
 * tour step, so they show whether Ask is on or not. Only the model's answer, "Ask the app", gives way to
 * Ask when it is on: offered on a question of three words or more, until it answers.
 * "How do I" alone, before a word that names anything, lists the first topics.
 */
export function helpOffer(query: string, ask: boolean, answered: boolean, team = true): { topics: HelpTopic[]; askApp: boolean } {
  const q = query.trim();
  const shown = helpTopics(team);
  return {
    topics: !q ? [] : asksHow(q) && helpWords(q).length === 0 ? shown.filter((t) => STARTER_TOPICS.includes(t.id)) : matchHelp(q, 3, asksHow(q), shown),
    askApp: !ask && !answered && asksHow(query) && query.trim().split(/\s+/).length >= 3,
  };
}
