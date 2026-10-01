import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { settings } from "@/lib/domain/schema";
import { DEFAULT_TEAM_ZONE, pickableZone, setTeamZone, teamZone } from "./zone";

/** D-164. The team's zone, kept in `settings` and read into `teamZone()` when the database opens. */
const KEY = "team_time_zone";

export interface StoredTeamZone {
  zone: string;
  changed_by: string | null;
  changed_at: string | null;
}

export function storedTeamZone(db: Db): StoredTeamZone {
  const row = db.select().from(settings).where(eq(settings.key, KEY)).get();
  const v = (row?.value ?? {}) as Partial<StoredTeamZone>;
  return { zone: pickableZone(v.zone) ?? DEFAULT_TEAM_ZONE, changed_by: v.changed_by ?? null, changed_at: v.changed_at ?? null };
}

/** Lays the stored zone over the default. Called once when the database opens. */
export function loadTeamZone(db: Db): string {
  setTeamZone(storedTeamZone(db).zone);
  return teamZone();
}

export function saveTeamZone(db: Db, zone: string, actor_id: string, now = new Date()): { ok: true } | { ok: false; message: string } {
  const picked = pickableZone(zone);
  if (!picked) return { ok: false, message: "Pick a time zone from the list." };
  const value: StoredTeamZone = { zone: picked, changed_by: actor_id, changed_at: now.toISOString() };
  db.insert(settings)
    .values({ key: KEY, value, updated_at: value.changed_at! })
    .onConflictDoUpdate({ target: settings.key, set: { value, updated_at: value.changed_at! } })
    .run();
  setTeamZone(picked);
  return { ok: true };
}
