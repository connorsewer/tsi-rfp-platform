"use server";

import { headers } from "next/headers";
import { getDb } from "@/lib/domain/db";
import { openActs } from "@/lib/today/acts";
import { TEAM_QUEUE } from "./actor";
import { canRead } from "./me";
import { hasSiteAccess } from "./site-gate";
import { searchPalette, type PaletteResults } from "./palette";

/**
 * ⌘K search. Read-only and local (SQL and the library index, never a model), so it can run as
 * the query changes. The root layout bundles it into every page, review links included, so it
 * checks the site password (or, with sign-in on, the session) itself (D-046).
 */
export async function searchPaletteAction(query: string, rfpId: string | null): Promise<PaletteResults> {
  if (!(await canRead(hasSiteAccess((await headers()).get("authorization"))))) return { rfps: [], requirements: [], library: [] };
  const db = getDb();
  return searchPalette(db, { query: query.slice(0, 200), rfpId, acts: openActs(db, TEAM_QUEUE) });
}
