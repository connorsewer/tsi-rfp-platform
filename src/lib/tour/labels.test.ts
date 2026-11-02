import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { VIEWS } from "@/lib/ask/views";
import { STAGES } from "@/lib/rfp/stages";
import { GUIDE_STAGES } from "./guide";
import { HELP_TOPICS } from "./help";
import { PAGE_HINTS } from "./hints";
import { TOUR_CHAPTERS } from "./steps";

/**
 * D-272. The help, the tour and Ask name the app's controls by the words they show. This holds those
 * words to the code: a control renamed or removed fails here, naming the topic or card to change, so
 * the help is fixed in the same PR as the screen. It reads the app's source, never a running page;
 * whether a control can be seen at a width is the UI's own check.
 */

const SRC = join(process.cwd(), "src");
const TOUR = join(SRC, "lib", "tour");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Every word the app's code holds, outside the help itself and the tests, as a screen would show it. */
const CODE = (() => {
  const raw = files(SRC)
    .filter((f) => !f.startsWith(TOUR))
    .map((f) => readFileSync(f, "utf8"))
    .join("\n")
    .replace(/&apos;|’/g, "'")
    .replace(/&quot;|[“”]/g, '"')
    .replace(/&amp;/g, "&");
  // A count drawn into a label ("Approve {clean} clean") reads as "#".
  return { raw, counted: raw.replace(/\$\{[^{}]*\}|\{[^{}]*\}/g, "#") };
})();

const shown = (name: string) => {
  const n = name.replace(/’/g, "'");
  return CODE.raw.includes(n) || CODE.counted.includes(n);
};

/** The app's pages, by route, as `src/app` names them. */
const ROUTES = new Set(
  files(join(SRC, "app"))
    .filter((f) => f.endsWith("page.tsx"))
    .map((f) => `/${relative(join(SRC, "app"), f)}`.replace(/\/page\.tsx$/, "") || "/")
    .map((r) => r.replace(/\/\([^)]+\)/g, "") || "/"),
);

/** Pages Ask reads that need no "How do I…" of their own, and why. Keep it short: a page people look for gets a topic. */
const NO_HOW: Record<string, string> = {
  "/people/[person_id]/expert-page": "an expert's page read inside Signet: nothing is done on it, and People's expert-page topic leads to it",
};

describe("help names only what the app shows (D-272)", () => {
  it("presses only controls the app still has", () => {
    const gone = HELP_TOPICS.flatMap((t) => t.ways.flatMap((w) => w.press.filter((p) => !shown(p.name)).map((p) => `${t.id}: ${p.kind} "${p.name}"`)));
    expect(gone, "A control was renamed or removed: change the topic's steps and words in lib/tour/help.ts").toEqual([]);
  });

  it("says in its words every control its steps press", () => {
    const unsaid = HELP_TOPICS.flatMap((t) => t.ways.flatMap((w) => w.press.filter((p) => !p.name.includes("#") && !t.a.includes(p.name)).map((p) => `${t.id}: "${p.name}"`)));
    expect(unsaid).toEqual([]);
  });

  it("starts every way on a page the app has", () => {
    const nowhere = HELP_TOPICS.flatMap((t) => t.ways.filter((w) => !ROUTES.has(w.start)).map((w) => `${t.id}: ${w.start}`));
    expect(nowhere).toEqual([]);
  });

  it("covers every page Ask reads, or says why not", () => {
    const started = new Set(HELP_TOPICS.flatMap((t) => t.ways.map((w) => w.start)));
    const missing = VIEWS.map((v) => v.route).filter((r) => !started.has(r) && !(r in NO_HOW));
    expect(missing, "A new page needs a How do I… topic that starts on it in lib/tour/help.ts, or a reason in NO_HOW").toEqual([]);
    expect(Object.keys(NO_HOW).filter((r) => !VIEWS.some((v) => v.route === r))).toEqual([]);
  });

  it("keeps each topic distinct, short and for the right people", () => {
    expect(new Set(HELP_TOPICS.map((t) => t.id)).size).toBe(HELP_TOPICS.length);
    const order = ["viewer", "writer", "super_admin"];
    for (const t of HELP_TOPICS) {
      expect(t.a.length, t.id).toBeLessThanOrEqual(240);
      expect(t.ways.length, t.id).toBeGreaterThan(0);
      expect(order.indexOf(t.shown), `${t.id}: seen by fewer people than can do it`).toBeLessThanOrEqual(order.indexOf(t.who));
    }
  });
});

describe("the tour, the guide and the hints name only what the app shows (D-272)", () => {
  const cards = TOUR_CHAPTERS.flatMap((c) => c.steps.map((s, i) => ({ id: `${c.key}.${i} ${s.title}`, ...s })));

  it("names controls a card's words say and the app still has", () => {
    const bad = cards.flatMap((c) => (c.names ?? []).flatMap((n) => [...(shown(n) ? [] : [`${c.id}: "${n}" is not in the app`]), ...(`${c.body} ${c.next ?? ""}`.includes(n) ? [] : [`${c.id}: "${n}" is not in its words`])]));
    expect(bad).toEqual([]);
  });

  it("rings something the app still marks", () => {
    // Each anchor names a mark in the code: a data attribute, an aria-label or an id. One of a card's alternatives is enough.
    const marks = (anchor: string) => [...anchor.matchAll(/\[(data-[a-z-]+|aria-label)\^?=['"]([^'"]+)['"]\]|#([a-z][\w-]*)|\[(data-[a-z-]+)\]/g)].map((m) => m[2] ?? m[3] ?? m[4]);
    const lost = cards.filter((c) => {
      const named = marks(c.anchor);
      return named.length > 0 && !named.some((m) => shown(m));
    });
    expect(lost.map((c) => `${c.id}: ${c.anchor}`)).toEqual([]);
  });

  it("puts each guide stage's work on tabs the stage has, and names its act as the app does", () => {
    const tabs = new Map(STAGES.map((s) => [s.label, s.sub.map((v) => v.label)]));
    for (const g of GUIDE_STAGES) {
      if (g.key !== "intake") for (const w of g.where) expect(tabs.get(g.label), `${g.key}: ${w}`).toContain(w);
      for (const act of g.next.split(/, then /)) expect(shown(act), `${g.key}: ${act}`).toBe(true);
    }
  });

  it("names in a page's hint only controls the app still has", () => {
    const bad = PAGE_HINTS.flatMap((h) => (h.names ?? []).filter((n) => !shown(n) || !h.text.includes(n)).map((n) => `${h.id}: ${n}`));
    expect(bad).toEqual([]);
  });
});
