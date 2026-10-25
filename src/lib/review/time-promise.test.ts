import { describe, expect, it } from "vitest";
import { aboutMinutes, minutesToReply, wordCount } from "./time-promise";

describe("the expert page's time promise", () => {
  it("reads an answer at about 200 words a minute, plus a minute to reply, never under 2", () => {
    expect(minutesToReply("review", 40)).toBe(2);
    expect(minutesToReply("review", 400)).toBe(3);
    expect(minutesToReply("review", 1000)).toBe(6);
    expect(minutesToReply("gate")).toBe(1);
    expect(minutesToReply("question")).toBe(3);
  });

  it("says it in words", () => {
    expect(aboutMinutes(1)).toBe("about 1 minute");
    expect(aboutMinutes(3)).toBe("about 3 minutes");
    expect(wordCount("  We hold SOC 2\nType II. ")).toBe(6);
  });
});
