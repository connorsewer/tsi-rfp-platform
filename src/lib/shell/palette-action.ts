"use server";

import { getDb } from "@/lib/domain/db";
import { searchPalette, type PaletteResults } from "./palette";

/** ⌘K search. Read-only; the palette calls it as the query changes. */
export async function searchPaletteAction(query: string, rfpId: string | null): Promise<PaletteResults> {
  return searchPalette(getDb(), { query: query.slice(0, 200), rfpId });
}
