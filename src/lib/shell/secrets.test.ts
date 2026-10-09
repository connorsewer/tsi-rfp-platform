import { describe, expect, it } from "vitest";
import { isSealed, openSecret, sealSecret, SecretUnavailable, secretsKeyState } from "./secrets";

const KEY = { SECRETS_KEY: "k".repeat(44) };

describe("secrets at rest (G-32c)", () => {
  it("stores as it is while SECRETS_KEY is unset or too short", () => {
    expect(secretsKeyState({})).toBe("unset");
    expect(secretsKeyState({ SECRETS_KEY: "short" })).toBe("short");
    expect(secretsKeyState(KEY)).toBe("set");
    expect(sealSecret("whsec_abc", {})).toBe("whsec_abc");
    expect(sealSecret("whsec_abc", { SECRETS_KEY: "short" })).toBe("whsec_abc");
    expect(openSecret("whsec_abc", {})).toBe("whsec_abc");
  });

  it("seals with a fresh nonce each time and opens with the same key", () => {
    const a = sealSecret("whsec_abc", KEY);
    const b = sealSecret("whsec_abc", KEY);
    expect(isSealed(a)).toBe(true);
    expect(a).not.toContain("whsec_abc");
    expect(a).not.toBe(b);
    expect(openSecret(a, KEY)).toBe("whsec_abc");
    expect(sealSecret(a, KEY)).toBe(a);
  });

  it("says why when the key is gone, changed, or the value was tampered with", () => {
    const a = sealSecret("whsec_abc", KEY);
    expect(() => openSecret(a, {})).toThrow(SecretUnavailable);
    expect(() => openSecret(a, {})).toThrow(/SECRETS_KEY isn't set/);
    expect(() => openSecret(a, { SECRETS_KEY: "j".repeat(44) })).toThrow(/different SECRETS_KEY/);
    const tampered = a.slice(0, -2) + (a.endsWith("A") ? "BB" : "AA");
    expect(() => openSecret(tampered, KEY)).toThrow(SecretUnavailable);
  });
});
