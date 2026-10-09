import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const scroller = readFileSync("src/components/ask/message-scroller.tsx", "utf8");
const panel = readFileSync("src/components/ask/ask-panel.tsx", "utf8");

describe("Ask's message scroller (R6)", () => {
  it("is a copy-in that keeps shadcn's MIT header and is listed in NOTICE", () => {
    expect(scroller).toMatch(/Copyright \(c\) 2023 shadcn/);
    expect(scroller).toMatch(/Permission is hereby granted, free of charge/);
    expect(readFileSync("src/components/ask/NOTICE", "utf8")).toMatch(/message-scroller\.tsx/);
  });

  it("stands on Base UI and the package's engine, never Radix", () => {
    expect(scroller).not.toMatch(/radix/i);
    expect(scroller).toMatch(/from "@shadcn\/react\/message-scroller"/);
    expect(scroller).toMatch(/from "@\/components\/ui\/button"/);
  });

  it("never makes the log a second live region: the panel's one polite region speaks (review finding 3)", () => {
    expect(scroller).toMatch(/aria-live="off"/);
    expect(panel.match(/aria-live=/g)?.length).toBe(1);
  });

  it("leaves the scrolling to the engine: no hand-rolled stick, scrollTop math or layout effect in the panel", () => {
    expect(panel).not.toMatch(/stick\.current|scrollTop|scrollHeight|useLayoutEffect/);
    expect(panel).toMatch(/<MessageScrollerProvider autoScroll defaultScrollPosition="last-anchor">/);
  });

  it("anchors every turn, so a new question is pinned near the top while its answer grows", () => {
    expect(panel).toMatch(/<MessageScrollerItem messageId=\{turn\.key \?\? turn\.turn_id\} scrollAnchor/);
  });

  it("keys a sent turn by the key it was sent with, so its id arriving doesn't remount it (review on #459)", () => {
    expect(panel).toMatch(/<Lands key=\{t\.key \?\? t\.turn_id\}/);
    expect(panel).not.toMatch(/key=\{t\.turn_id\}|messageId=\{t\.turn_id\}/);
  });
});
