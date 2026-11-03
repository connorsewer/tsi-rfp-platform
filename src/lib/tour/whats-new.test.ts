import { describe, expect, it } from "vitest";
import { atLeast } from "./how";
import { HELP_GROUPS, HELP_TOPICS, helpGroups } from "./help";
import { LATEST_NEW, WHATS_NEW, whatsNewFor, whatsNewHref } from "./whats-new";
import { hasNew, isNew, todayEastern } from "@/lib/shell/whats-new-seen";

describe("What is new (D-345)", () => {
  it("is dated from Oct 19, newest first", () => {
    for (const l of WHATS_NEW) expect(l.date, l.text).toMatch(/^2026-\d\d-\d\d$/);
    expect(WHATS_NEW.every((l) => l.date >= "2026-10-19")).toBe(true);
    expect(WHATS_NEW.map((l) => l.date)).toEqual([...WHATS_NEW.map((l) => l.date)].sort().reverse());
    expect(LATEST_NEW).toBe(WHATS_NEW[0].date);
    // A line dated after today (Eastern) keeps Help's dot on after What is new is opened, since opening it stores today.
    expect(LATEST_NEW <= todayEastern(), `newest line ${LATEST_NEW} is after today`).toBe(true);
  });

  it("says each change in one or two short plain sentences", () => {
    for (const l of WHATS_NEW) {
      expect(l.text.length, l.text).toBeLessThanOrEqual(220);
      expect(l.text.split(/[.?!](?:\s|$)/).filter((s) => s.trim()).length, l.text).toBeLessThanOrEqual(3);
      // Design: "include", "download", "select" and "choose", never these; no short forms.
      expect(l.text, l.text).not.toMatch(/\b(print|prints|printed|export|exports|exported|tick|ticks|pick|picks|picked|sure|SME)\b|n['’]t\b|['’](ll|re|ve|d|m)\b/i);
      expect(l.place.trim(), l.text).not.toBe("");
    }
  });

  it("links each line to a help topic the same readers see, or a page", () => {
    const topics = new Map(HELP_TOPICS.map((t) => [t.id, t]));
    for (const l of WHATS_NEW) {
      if (l.topic) {
        const t = topics.get(l.topic);
        expect(t, `${l.text}: no topic ${l.topic}`).toBeTruthy();
        expect(atLeast(l.who, t!.who), `${l.text}: its topic is for ${t!.who}`).toBe(true);
        expect(whatsNewHref(l)).toBe(`/help#${l.topic}`);
      } else if (l.href) expect(l.href).toMatch(/^\//);
    }
    expect(new Set(WHATS_NEW.map((l) => l.text)).size).toBe(WHATS_NEW.length);
  });

  it("shows a viewer only what a viewer sees", () => {
    const viewer = whatsNewFor("viewer");
    expect(viewer.length).toBeGreaterThan(0);
    expect(viewer.every((l) => l.who === "viewer")).toBe(true);
    expect(whatsNewFor("super_admin")).toHaveLength(WHATS_NEW.length);
  });

  it("shows the dot once on a new browser with no New marks, then only for lines after the day stored", () => {
    expect(hasNew(null, "2026-10-30")).toBe(true);
    expect(isNew(null, "2026-10-30")).toBe(false);
    expect(hasNew("2026-10-30", "2026-10-30")).toBe(false);
    expect(hasNew("2026-10-29", "2026-10-30")).toBe(true);
    expect(isNew("2026-10-29", "2026-10-30")).toBe(true);
    expect(isNew("2026-10-29", "2026-10-29")).toBe(false);
  });
});

describe("Help's groups (D-345)", () => {
  it("put every topic in one group, in the file's order", () => {
    for (const g of HELP_GROUPS) expect(HELP_TOPICS.some((t) => t.id === g.first), g.first).toBe(true);
    const groups = helpGroups();
    expect(groups.map((g) => g.name)).toEqual(HELP_GROUPS.map((g) => g.name));
    // Every topic shows once, and a moved topic keeps its place in the list's order within its group.
    expect(groups.flatMap((g) => g.topics.map((t) => t.id)).sort()).toEqual(HELP_TOPICS.map((t) => t.id).sort());
    for (const g of groups) expect(g.topics).toEqual(HELP_TOPICS.filter((t) => g.topics.includes(t)));
    expect(groups.find((g) => g.name === "Experts and review")?.topics.map((t) => t.id)).toContain("expert-remind");
    expect(groups[0].topics.map((t) => t.id)).toContain("whats-new");
  });

  it("leave out a group with no topic for the reader", () => {
    const viewer = helpGroups(HELP_TOPICS.filter((t) => atLeast("viewer", t.who)));
    expect(viewer.every((g) => g.topics.length > 0)).toBe(true);
    expect(viewer.flatMap((g) => g.topics).some((t) => t.id === "approve")).toBe(false);
  });
});
