import { describe, expect, it } from "vitest";
import { rootOnLiveDb } from "./db";

describe("root on the live database (G-06b)", () => {
  it("warns only for root on a database under /app/data", () => {
    expect(rootOnLiveDb("/app/data/hosted.sqlite", 0)).toBe(true);
    expect(rootOnLiveDb("/app/data/hosted.sqlite", 1000)).toBe(false);
    expect(rootOnLiveDb("./data/rfp.sqlite", 0)).toBe(false);
    expect(rootOnLiveDb("/app/database.sqlite", 0)).toBe(false);
    expect(rootOnLiveDb(":memory:", 0)).toBe(false);
    expect(rootOnLiveDb("/app/data/hosted.sqlite", undefined)).toBe(false);
  });
});
