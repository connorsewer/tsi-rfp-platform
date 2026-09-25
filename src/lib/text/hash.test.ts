import { describe, expect, it } from "vitest";
import { contentHash, sha256Hex, textHash32 } from "./hash";

// Stored hashes depend on these formulas never changing.
describe("text hashes", () => {
  it("are plain sha256 hex of UTF-8 text", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(textHash32("abc")).toBe("ba7816bf8f01cfea414140de5dae2223");
  });

  it("hash an entry as title, newline, body", () => {
    expect(contentHash("MFA", "We use MFA.")).toBe(sha256Hex("MFA\nWe use MFA."));
  });
});
