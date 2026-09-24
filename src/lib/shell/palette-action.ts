"use server";

import { headers } from "next/headers";
import { getDb } from "@/lib/domain/db";
import { hasSiteAccess } from "./site-gate";
import { searchPalette, type PaletteResults } from "./palette";

/**
 * ⌘K search. Read-only; the palette calls it as the query changes. The root layout bundles it
 * into every page, review links included, so it checks the site password itself (D-046).
 */
export async function searchPaletteAction(query: string, rfpId: string | null): Promise<PaletteResults> {
  if (!hasSiteAccess((await headers()).get("authorization"))) return { rfps: [], requirements: [], library: [] };
  return searchPalette(getDb(), { query: query.slice(0, 200), rfpId });
}
