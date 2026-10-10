"use client";

import { createContext, useContext, useMemo, useRef } from "react";

/**
 * D-191. Whether Ask's tables can be added to Insights here (signed in, with Ask's tables on), and
 * which of a turn's tables already are, asked once per turn and kept while the page stays open, so
 * a table on Insights says Remove wherever it is drawn again.
 */
type Added = Record<string, string>;
type InsightsAdd = { on: boolean; added(turn_id: string): Promise<Added | null>; mark(turn_id: string, call: string, table_id: string | null): void; forget(): void };

const OFF: InsightsAdd = { on: false, added: async () => null, mark: () => {}, forget: () => {} };
const Ctx = createContext<InsightsAdd>(OFF);

export const TABLES_ROUTE = "/api/insights/tables";

export function InsightsAddProvider({ on, children }: { on: boolean; children: React.ReactNode }) {
  const turns = useRef(new Map<string, Promise<Added | null>>());
  const value = useMemo<InsightsAdd>(
    () =>
      on
        ? {
            on,
            added(turn_id) {
              const known = turns.current.get(turn_id);
              if (known) return known;
              const asked = fetch(`${TABLES_ROUTE}?turn=${encodeURIComponent(turn_id)}`, { cache: "no-store" })
                .then(async (res) => (res.ok ? ((await res.json()) as { added?: Added }).added ?? null : null))
                .catch(() => null)
                .then((added) => {
                  // A turn the server couldn't answer for is asked again next time, rather than kept wrong.
                  if (!added) turns.current.delete(turn_id);
                  return added;
                });
              turns.current.set(turn_id, asked);
              return asked;
            },
            mark(turn_id, call, table_id) {
              const was = turns.current.get(turn_id) ?? Promise.resolve<Added | null>({});
              turns.current.set(
                turn_id,
                was.then((added) => {
                  const next: Added = { ...(added ?? {}) };
                  if (table_id) next[call] = table_id;
                  else delete next[call];
                  return next;
                }),
              );
            },
            // Removed on Insights itself: every turn is asked again.
            forget() {
              turns.current.clear();
            },
          }
        : OFF,
    [on],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useInsightsAdd = () => useContext(Ctx);
