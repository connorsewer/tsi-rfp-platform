import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * G-32c. Secrets the app keeps in its own database (a hook's signing secret, a Claude routine's
 * token) are sealed with AES-256-GCM under a key from `SECRETS_KEY`. Until that variable is set
 * they are stored as they are, and Settings › Agents says so; a value sealed earlier still opens
 * once the key is back. Any later secret kept in Settings uses the same two calls.
 */

const PREFIX = "enc:v1:";
/** A random value at least this long: `openssl rand -base64 32` gives 44 characters. */
export const SECRETS_KEY_MIN = 32;

type Env = Record<string, string | undefined>;

export type SecretsKeyState = "set" | "unset" | "short";

export function secretsKeyState(env: Env = process.env): SecretsKeyState {
  const raw = env.SECRETS_KEY?.trim();
  if (!raw) return "unset";
  return raw.length < SECRETS_KEY_MIN ? "short" : "set";
}

/**
 * Why the server must not start, or null. A SECRETS_KEY that is set but short is a mistake, not a
 * choice: starting would store every secret unencrypted while the variable says otherwise. The
 * sentence never carries the value.
 */
export function secretsKeyProblem(env: Env = process.env): string | null {
  return secretsKeyState(env) === "short"
    ? `SECRETS_KEY is set but shorter than ${SECRETS_KEY_MIN} characters, so the server did not start. Set it to a longer random value (openssl rand -base64 32), or remove it.`
    : null;
}

function key(env: Env): Buffer | null {
  return secretsKeyState(env) === "set" ? createHash("sha256").update(env.SECRETS_KEY!.trim()).digest() : null;
}

export const isSealed = (stored: string) => stored.startsWith(PREFIX);

/** The stored form: sealed when the key is set, else the value as it is. */
export function sealSecret(plain: string, env: Env = process.env): string {
  const k = key(env);
  if (!k || isSealed(plain)) return plain;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return PREFIX + [iv, cipher.getAuthTag(), body].map((b) => b.toString("base64url")).join(":");
}

export class SecretUnavailable extends Error {}

/** The value itself. A sealed value with no key, or the wrong key, throws SecretUnavailable with a sentence. */
export function openSecret(stored: string, env: Env = process.env): string {
  if (!isSealed(stored)) return stored;
  const k = key(env);
  if (!k) throw new SecretUnavailable("This secret was stored encrypted, and SECRETS_KEY isn't set. Set it back, or save the wake address again.");
  const [iv, tag, body] = stored.slice(PREFIX.length).split(":").map((p) => Buffer.from(p, "base64url"));
  try {
    const decipher = createDecipheriv("aes-256-gcm", k, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretUnavailable("This secret was stored under a different SECRETS_KEY. Set the old one back, or save the wake address again.");
  }
}
