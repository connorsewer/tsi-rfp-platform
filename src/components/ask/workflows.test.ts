import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { typingAt } from "./mentions";
import { workflowsMatching, type WorkflowRow } from "./workflows";

// The composer's "/" menu offers the server's workflows and sends one's words only on a press or Enter.

const rows: WorkflowRow[] = [
  {
    slash: "/brief",
    label: "Brief me",
    says: "Brief me in five lines or fewer.",
  },
  {
    slash: "/draft",
    label: "Draft the open questions",
    says: "Draft every open question on this RFP.",
  },
  {
    slash: "/redraft",
    label: "Redraft what was sent back",
    says: "Propose new words for what came back.",
  },
  {
    slash: "/ready",
    label: "What's left before final QA",
    says: "What is still open before final QA on this RFP?",
  },
];

describe('the "/" menu (pure)', () => {
  it("opens only as the message's first character", () => {
    expect(typingAt("/dr", 3)).toEqual({ menu: "/", query: "dr", from: 0 });
    expect(typingAt("draft /dr", 9)).toBeNull();
    expect(typingAt("/draft now", 10)).toBeNull();
  });

  it("matches the start of a slash or of a word of its name, in the server's order", () => {
    expect(workflowsMatching(rows, "").map((w) => w.slash)).toEqual([
      "/brief",
      "/draft",
      "/redraft",
      "/ready",
    ]);
    expect(workflowsMatching(rows, "re").map((w) => w.slash)).toEqual([
      "/redraft",
      "/ready",
    ]);
    expect(workflowsMatching(rows, "QA").map((w) => w.slash)).toEqual([
      "/ready",
    ]);
    expect(workflowsMatching(rows, "aft")).toEqual([]);
  });
});

describe("the composer and the panel", () => {
  const composer = readFileSync("src/components/ask/composer.tsx", "utf8");
  const panel = readFileSync("src/components/ask/ask-panel.tsx", "utf8");

  it("takes a workflow on a press or Enter, never Tab: Tab only puts a name in the words", () => {
    expect(composer.match(/onWorkflow\(/g)?.length).toBe(1);
    expect(composer).toMatch(
      /e\.key === "Enter" \|\| \(e\.key === "Tab" && menu\)/,
    );
  });

  it("sends the workflow's own words, naming it, so the server checks it's offered here", () => {
    expect(panel).toMatch(
      /dispatch\(w\.says, \{ \.\.\.contextNow\(\), workflow: w\.slash \}, \[\]\)/,
    );
  });

  it("keeps Send live (IX-05): an empty field puts the person in it, a second message waits in the field while one is Queued", () => {
    expect(composer).not.toMatch(/disabled=\{!draft/);
    expect(composer).toMatch(/>Queued</);
    expect(panel).toMatch(
      /if \(!message\) return composer\.current\?\.focus\(\);/,
    );
  });
});

describe("a clarifying question's choices (IX-05)", () => {
  const view = readFileSync("src/components/ask/turn-view.tsx", "utf8");
  const clarify = view.slice(view.indexOf("function ClarifyView"));

  it("are presses only on the latest turn, held only while a turn runs", () => {
    expect(clarify.match(/disabled=\{!idle\}/g)?.length).toBe(2);
    expect(clarify).not.toMatch(/disabled=\{!can\}|disabled=\{!latest/);
  });

  it("are a record on an earlier turn, the one sent next marked as taken", () => {
    const earlier = clarify.slice(
      0,
      clarify.indexOf(
        '  return (\n    <div className="flex flex-col gap-2 rounded-md',
      ),
    );
    expect(earlier).not.toMatch(/<Button/);
    expect(earlier).toMatch(/r\.sends === answered/);
    expect(earlier).toMatch(/sr-only">Chosen: /);
  });
});
