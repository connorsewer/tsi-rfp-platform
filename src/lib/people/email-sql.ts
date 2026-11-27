import type Database from "better-sqlite3";
import { inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { emailKey } from "./email";

/** The SQL name of `emailKey`. */
const EMAIL_KEY_FN = "email_key";

/**
 * Gives a connection `email_key()`, the same key `emailKey` gives in code. `openDb` calls it; so must anything
 * that wraps its own better-sqlite3 connection in drizzle (the scripts), or `emailIs` there fails with "no such function".
 * Server-only: client code compares addresses with `./email` alone.
 */
export function registerEmailKey<T extends Database.Database>(sqlite: T): T {
  sqlite.function(EMAIL_KEY_FN, { deterministic: true }, (email: unknown) => (typeof email === "string" ? emailKey(email) : null));
  return sqlite;
}

/** A stored email column's key in SQL, the same key `emailKey` gives in code. */
const keyOf = (column: AnyColumn): SQL => sql`${sql.raw(EMAIL_KEY_FN)}(${column})`;

/** Where the stored address is this one, case and spaces at the ends aside. */
export const emailIs = (column: AnyColumn, email: string): SQL => sql`${keyOf(column)} = ${emailKey(email)}`;

/** Where the stored address is any of these. */
export const emailIn = (column: AnyColumn, emails: readonly string[]): SQL => inArray(keyOf(column), emails.map(emailKey));
