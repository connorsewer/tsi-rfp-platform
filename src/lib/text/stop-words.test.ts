import { describe, expect, it } from "vitest";
import { questionWords as similarWords } from "@/lib/outcomes/similar";
import { questionWords as lastTimeWords } from "@/lib/write/last-time";
import { QUESTION_STOP_WORDS } from "./stop-words";

describe("QUESTION_STOP_WORDS", () => {
  it("drops the filler both question matchers used to drop", () => {
    for (const w of ["the", "please", "describe", "explain", "which", "including", "our", "does"]) expect(QUESTION_STOP_WORDS.has(w)).toBe(true);
  });

  it("keeps the words that carry a question's meaning", () => {
    for (const w of ["encrypt", "backups", "mfa", "insurance", "not", "no"]) expect(QUESTION_STOP_WORDS.has(w)).toBe(false);
  });

  it("is the one list: Write's last time and similar bids read a question the same way", () => {
    const q = "Please explain how your organization will encrypt backups, including which keys are used (e.g. AES).";
    expect([...lastTimeWords(q)].sort()).toEqual([...similarWords(q)].sort());
    expect([...similarWords(q)].sort()).toEqual(["aes", "backups", "encrypt", "keys", "organization", "used"]);
  });
});
