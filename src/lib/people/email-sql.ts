import { inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { emailKey } from "./email";

/** The SQL name of `emailKey`, registered on every connection `openDb` opens. */
export const EMAIL_KEY_FN = "email_key";

/** A stored email column's key in SQL, the same key `emailKey` gives in code. */
const keyOf = (column: AnyColumn): SQL => sql`${sql.raw(EMAIL_KEY_FN)}(${column})`;

/** Where the stored address is this one, case and spaces at the ends aside. */
export const emailIs = (column: AnyColumn, email: string): SQL => sql`${keyOf(column)} = ${emailKey(email)}`;

/** Where the stored address is any of these. */
export const emailIn = (column: AnyColumn, emails: readonly string[]): SQL => inArray(keyOf(column), emails.map(emailKey));
