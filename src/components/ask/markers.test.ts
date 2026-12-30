import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dayWords, markersBefore } from "./markers";

const Z = "America/Chicago";
const NOW = new Date("2026-10-09T20:00:00Z"); // Fri Oct 9, 3 pm in Chicago
const at = (started_at: string, title: string | null = "Today") => ({ started_at, context: title === null ? null : { path: "/x", title } });
const answer = readFileSync("src/components/ask/answer.tsx", "utf8");
const css = readFileSync("src/app/globals.css", "utf8");

describe("markers between turns (DESIGN.md Ask Markers)", () => {
  it("names a day as Today, Yesterday, or its weekday and date, in the team's zone", () => {
    expect(dayWords("2026-10-09T13:00:00Z", Z, NOW)).toBe("Today");
    // 1 am UTC on the 9th is still the 8th in Chicago.
    expect(dayWords("2026-10-09T01:00:00Z", Z, NOW)).toBe("Yesterday");
    expect(dayWords("2026-10-06T15:00:00Z", Z, NOW)).toBe("Tue, Oct 6");
  });

  it("calls the short day of the spring change Yesterday just after midnight", () => {
    // Monday 9 March 2026, 12:30 am in Chicago; Sunday had 23 hours.
    expect(dayWords("2026-03-08T18:00:00Z", Z, new Date("2026-03-09T05:30:00Z"))).toBe("Yesterday");
  });

  it("breaks the day only where it changes, and above the first turn only when that wasn't today", () => {
    expect(markersBefore(null, at("2026-10-09T15:00:00Z"), Z, NOW)).toEqual([]);
    expect(markersBefore(null, at("2026-10-08T15:00:00Z"), Z, NOW)).toEqual(["Yesterday"]);
    expect(markersBefore(at("2026-10-08T15:00:00Z"), at("2026-10-08T16:00:00Z"), Z, NOW)).toEqual([]);
    expect(markersBefore(at("2026-10-08T15:00:00Z"), at("2026-10-09T15:00:00Z"), Z, NOW)).toEqual(["Today"]);
  });

  it("says the page the person moved to by its title, never a path, and nothing without both titles", () => {
    expect(markersBefore(at("2026-10-09T15:00:00Z", "Today"), at("2026-10-09T16:00:00Z", "Plan & assign"), Z, NOW)).toEqual(["You moved to Plan & assign"]);
    expect(markersBefore(at("2026-10-09T15:00:00Z", "Today"), at("2026-10-09T16:00:00Z", "Today"), Z, NOW)).toEqual([]);
    expect(markersBefore(at("2026-10-09T15:00:00Z", null), at("2026-10-09T16:00:00Z", "Plan & assign"), Z, NOW)).toEqual([]);
    expect(markersBefore(at("2026-10-08T15:00:00Z", "Today"), at("2026-10-09T16:00:00Z", "RFPs"), Z, NOW)).toEqual(["Today", "You moved to RFPs"]);
  });
});

describe("the word cascade (DESIGN.md Motion)", () => {
  it("fades each word 12 ms apart, capped at 240 ms, as opacity only, and the sentence as one under reduced motion", () => {
    expect(answer).toMatch(/const WORD_MS = 12;/);
    expect(answer).toMatch(/const CASCADE_MS = 240;/);
    expect(answer).toMatch(/Math\.min\(word\+\+ \* WORD_MS, CASCADE_MS\)/);
    expect(answer).toMatch(/className="animate-word motion-reduce:animate-none"/);
    expect(answer).toMatch(/<span className="motion-reduce:animate-fade">/);
    expect(css).toMatch(/@keyframes tsi-word \{\s*from \{\s*opacity: 0;\s*\}\s*\}/);
  });
});
