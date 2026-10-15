import { eq } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { countGrouped } from "@/lib/format/count";
import { isClosed } from "@/lib/rfp/lifecycle";
import { hiddenRfp } from "@/lib/shell/missing";
import { actDefsFor } from "./acts";
import { matchRoute } from "./view";

type Shows = Record<string, unknown>;
const many = (shows: Shows, key: string): number => (typeof shows[key] === "number" ? (shows[key] as number) : 0);

/**
 * D3: the page's own next act, by route. Each is an act the page's own button takes and Ask may take for
 * the person, never an always-human one, and its sentence comes from what the act's own preview read, so
 * it says how many and never offers what the act would refuse now. A sentence that would say nothing new
 * (no number, or suggestions already open to read) is null.
 */
export const PAGE_ACT: Readonly<Record<string, { act: string; says: (shows: Shows) => string | null }>> = {
  "/rfps/[rfp_id]/plan": {
    act: "owner_fill_from_areas",
    says: (s) => {
      const n = many(s, "questions");
      return n === 1 ? "Assign the question with no writer by subject area" : n > 1 ? `Assign the ${countGrouped(n, "question")} with no writer by subject area` : null;
    },
  },
  "/rfps/[rfp_id]/drafting": {
    act: "draft_all",
    says: (s) => {
      const n = many(s, "answers");
      return n === 1 ? "Draft the question that has no draft yet" : n > 1 ? `Draft the ${countGrouped(n, "question")} that have no draft yet` : null;
    },
  },
  // Suggestions already open are the page's to read; asking again would replace them.
  "/rfps/[rfp_id]/qa": { act: "buyer_questions_suggest", says: (s) => (many(s, "open") === 0 ? "Suggest questions to ask the buyer" : null) },
};

/**
 * The page's next act for this person, as the empty state's first suggestion, or null. Like the ghost it
 * is the app's sentence, never a model's, and it reads only what the act's preview reads. Picking it puts
 * the words in the composer; nothing runs until the person sends them, and then Ask takes the act its
 * usual way (a card where it can't be undone).
 */
export async function pageAct(db: Db, principal: Principal, path: string, rfp_id: string): Promise<string | null> {
  const pathname = path.split(/[?#]/)[0];
  const at = Object.entries(PAGE_ACT).find(([route]) => matchRoute(route, pathname)?.rfp_id === rfp_id);
  if (!at || hiddenRfp(db, rfp_id, principal.actor_id)) return null;
  const [, { act, says }] = at;
  const def = actDefsFor(principal).find((d) => d.name === act);
  const input = def?.input.safeParse({ rfp_id });
  if (!def?.preview || !input?.success) return null;
  // A closed RFP takes none of these acts (the run's own closed check), so it suggests none.
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp || isClosed(rfp.state)) return null;
  try {
    const drawn = await def.preview(input.data, { db, principal });
    if (isActionRefusal(drawn)) return null;
    return says(drawn.shows && typeof drawn.shows === "object" ? (drawn.shows as Shows) : {});
  } catch {
    // An RFP the preview can't read (gone mid-request) has no next act; the chips fall back to questions.
    return null;
  }
}
