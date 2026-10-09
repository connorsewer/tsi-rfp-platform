import { sha256Hex } from "@/lib/text/hash";

/** JSON with its keys in order, so the same value always reads the same way after a trip through the database. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value ?? null);
}

/**
 * A record's version on a card, for a table that keeps none (WO-ask step 0b, H2): a short digest of
 * the fields its preview read. A press draws the preview again and refuses `moved_on` once any of
 * them changed, so a card never runs on a record that moved after it was shown.
 */
export const digest = (...fields: unknown[]): string => sha256Hex(canonical(fields)).slice(0, 16);

/** A name or title in a card's sentence, quoted. */
export const quoted = (text: string) => `"${text}"`;
