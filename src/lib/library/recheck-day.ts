import { storedInstant } from "@/lib/time/zone";

/** A library recheck day ("2027-01-31") as the instant stored for it: midday UTC, the same day on every US clock (bulk.ts's rule). */
export const recheckDayIso = (day: string): string => `${day}T12:00:00.000Z`;

/**
 * A recheck date from a document, a filename year or an import, as the instant stored (primitive obsession PR 3): a bare day by
 * `recheckDayIso`, anything else as `readInstant` reads it on TSI's clock. Null when it reads nothing.
 */
export const recheckDueIso = (value: string | null | undefined): string | null =>
  !value ? null : /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? recheckDayIso(value.trim()) : storedInstant(value);
