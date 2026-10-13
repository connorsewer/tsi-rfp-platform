import type { Db } from "@/lib/domain/db";
import { settings } from "@/lib/domain/schema";
import type { Tx } from "@/lib/domain/tx";

/** Writes one settings row: adds the key, or replaces its value. `at` is stored as the row's updated_at. */
export function putSetting(db: Db | Tx, key: string, value: unknown, at: string): void {
  db.insert(settings).values({ key, value, updated_at: at }).onConflictDoUpdate({ target: settings.key, set: { value, updated_at: at } }).run();
}
