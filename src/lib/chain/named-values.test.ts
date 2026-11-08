import { describe, expect, it } from "vitest";
import { QUIET_KINDS } from "@/lib/chain/queue";
import { CHECKS_KIND } from "@/lib/draft/check-answer";
import { PICTURE_READ_KIND } from "@/lib/media/picture-job";
import { BEAT_MS } from "@/lib/ask/turn";
import { TURN_STALE_MS } from "@/lib/ask/store";
import { KEEPALIVE_MS } from "@/lib/ask/keepalive";
import { EXPERT_FILE_POLL_FOR_MS, EXPERT_FILE_READ_MS } from "@/lib/review/expert-file-limits";
import { REVIEW_DAYS_MAX, REVIEW_DAYS_MIN, REVIEW_RANGE_WORDS } from "@/lib/facts/terms";

describe("values that must agree across files", () => {
  it("keeps quiet only job kinds that exist, by their own names", () => {
    expect([...QUIET_KINDS].sort()).toEqual([CHECKS_KIND, PICTURE_READ_KIND].sort());
  });

  it("beats an Ask turn often enough that a live turn is never taken for one cut off by a restart", () => {
    // Two beats may go missing under load before the turn reads as stale.
    expect(BEAT_MS * 2).toBeLessThan(TURN_STALE_MS);
    expect(KEEPALIVE_MS).toBeLessThan(TURN_STALE_MS);
  });

  it("keeps asking for a file's reading longer than the server may spend on it", () => {
    expect(EXPERT_FILE_POLL_FOR_MS).toBeGreaterThan(EXPERT_FILE_READ_MS);
  });

  it("says the fact check range the checks hold", () => {
    expect([REVIEW_DAYS_MIN, REVIEW_DAYS_MAX]).toEqual([7, 730]);
    expect(REVIEW_RANGE_WORDS).toBe("Check it every 7 to 730 days.");
  });
});
