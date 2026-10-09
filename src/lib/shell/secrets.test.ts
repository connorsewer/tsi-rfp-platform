import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isSealed, needsSeal, openSecret, sealSecret, SecretUnavailable, secretsKeyState } from "./secrets";

const KEY = { SECRETS_KEY: "k".repeat(44) };
const HERE = "agent_hooks.secret:key-1";

/** A value as the first version sealed it: enc:v1, no context. */
function sealedV1(plain: string, env: Record<string, string>) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(env.SECRETS_KEY).digest(), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return "enc:v1:" + [iv, cipher.getAuthTag(), body].map((b) => b.toString("base64url")).join(":");
}

describe("secrets at rest (G-32c)", () => {
  it("stores as it is while SECRETS_KEY is unset or too short", () => {
    expect(secretsKeyState({})).toBe("unset");
    expect(secretsKeyState({ SECRETS_KEY: "short" })).toBe("short");
    expect(secretsKeyState(KEY)).toBe("set");
    expect(sealSecret("whsec_abc", HERE, {})).toBe("whsec_abc");
    expect(sealSecret("whsec_abc", HERE, { SECRETS_KEY: "short" })).toBe("whsec_abc");
    expect(openSecret("whsec_abc", HERE, {})).toBe("whsec_abc");
    expect(needsSeal("whsec_abc", {})).toBe(false);
  });

  it("seals with a fresh nonce each time and opens with the same key", () => {
    const a = sealSecret("whsec_abc", HERE, KEY);
    const b = sealSecret("whsec_abc", HERE, KEY);
    expect(a.startsWith("enc:v2:")).toBe(true);
    expect(isSealed(a)).toBe(true);
    expect(needsSeal(a, KEY)).toBe(false);
    expect(a).not.toContain("whsec_abc");
    expect(a).not.toBe(b);
    expect(openSecret(a, HERE, KEY)).toBe("whsec_abc");
    expect(sealSecret(a, HERE, KEY)).toBe(a);
  });

  it("doesn't open a value copied to another place", () => {
    const a = sealSecret("whsec_abc", HERE, KEY);
    expect(() => openSecret(a, "agent_hooks.token:key-1", KEY)).toThrow(SecretUnavailable);
    expect(() => openSecret(a, "agent_hooks.secret:key-2", KEY)).toThrow(SecretUnavailable);
  });

  it("still opens a value the first version sealed, and asks for it to be sealed again", () => {
    const old = sealedV1("whsec_abc", KEY);
    expect(isSealed(old)).toBe(true);
    expect(openSecret(old, HERE, KEY)).toBe("whsec_abc");
    expect(needsSeal(old, KEY)).toBe(true);
    expect(() => openSecret(old, HERE, { SECRETS_KEY: "j".repeat(44) })).toThrow(/different SECRETS_KEY/);
  });

  it("says why when the key is gone, changed, or the value was tampered with", () => {
    const a = sealSecret("whsec_abc", HERE, KEY);
    expect(() => openSecret(a, HERE, {})).toThrow(SecretUnavailable);
    expect(() => openSecret(a, HERE, {})).toThrow(/SECRETS_KEY isn't set/);
    expect(() => openSecret(a, HERE, { SECRETS_KEY: "j".repeat(44) })).toThrow(/different SECRETS_KEY/);
    const tampered = a.slice(0, -2) + (a.endsWith("A") ? "BB" : "AA");
    expect(() => openSecret(tampered, HERE, KEY)).toThrow(SecretUnavailable);
  });
});
