import { eq } from "drizzle-orm";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { canMakeGoNoGo } from "@/lib/decide/go-no-go";
import { outsideIn } from "@/lib/go-no-go/outside";
import { goNoGoLinks } from "@/lib/go-no-go/share";
import { latestGoNoGo } from "@/lib/go-no-go/store";
import { actorName } from "@/lib/shell/people";
import { defineView } from "../view";

/**
 * Triage › Decision › Go/no-go summary: the newest frozen version, read back from its event and
 * never rebuilt, so Ask reads what was made and shared. The buyer's and the CRM's words in it come
 * back marked (`outsideIn`). Before the first version it says whether one can be made. Its links
 * are listed as the page lists them, by id and person, never with the link itself: the link is the
 * reviewer's credential.
 */
export const goNoGoView = defineView({
  route: "/rfps/[rfp_id]/decision/summary",
  title: "Go/no-go summary",
  read: ({ db, params }) => {
    const rfp = db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, params.rfp_id)).get();
    if (!rfp) return null;
    const latest = latestGoNoGo(db, params.rfp_id);
    if (!latest) return { made: false, can_make: canMakeGoNoGo(db, params.rfp_id), opens: "once the decision package is made or a decision is recorded" };
    const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
    const who = (id: string | null) => (id ? actorName(id, roster) : null);
    const summary = outsideIn(latest.summary);
    const h = summary.headline;
    // Names, not ids: who decided, and whose call it is while nobody has.
    let headline;
    if (h.state === "decided") headline = { ...h, decided_by: who(h.decided_by) };
    else if (h.state === "suggested") {
      const { owner_id, ...rest } = h;
      headline = { ...rest, owner: who(owner_id) };
    } else headline = h;
    return {
      made: true,
      version: { sequence: latest.sequence, made_at: latest.made_at, made_by: who(latest.made_by) },
      summary: { ...summary, headline },
      links: goNoGoLinks(db, params.rfp_id).map((l) => ({ id: l.review_id, to: l.person, version: l.sequence, made_by: who(l.made_by), state: l.state, open_until: l.state === "open" ? l.expires_at : null })),
    };
  },
});
