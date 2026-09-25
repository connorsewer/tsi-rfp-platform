import { createHash } from "node:crypto";

/**
 * The text hashes stored hashes are compared by. Modules that must agree (the facts check and
 * fact links; the importer and library edits; the gateway and the judge) share these so the
 * formulas can't drift apart.
 */

/** Hex sha256 of UTF-8 text. */
export const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** The short text hash (first 32 hex characters) the facts check and library families store. */
export const textHash32 = (text: string): string => sha256Hex(text).slice(0, 32);

/** An entry's content hash: title and body, as the importer, edits and snapshots read it. */
export const contentHash = (title: string, body: string): string => sha256Hex(`${title}\n${body}`);
