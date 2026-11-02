import { eq } from "drizzle-orm";
import { people } from "@/lib/domain/schema";
import { pageSections } from "@/lib/review/expert-page-view";
import { defineView } from "../view";

/**
 * D-341. An expert's page read inside Signet: each RFP with what still waits for them and what they did in
 * the last 30 days, as the expert sees it. Never their link. A viewer's role does not see the page.
 */
export const expertPageView = defineView({
  route: "/people/[person_id]/expert-page",
  title: "Expert page",
  roleShaped: true,
  read: ({ db, params, principal }) => {
    if (principal.role === "viewer") return null;
    const person = db.select({ id: people.person_id, name: people.name }).from(people).where(eq(people.person_id, params.person_id)).get();
    if (!person) return null;
    const base = `/people/${person.id}/expert-page`;
    const sections = pageSections(db, { person_id: person.id }, "", new Date(), { base });
    const item = (e: (typeof sections)[number]["entries"][number]) => ({ title: e.title, kind: e.kind, due: e.due_at, opens: e.path });
    return {
      expert: person.name,
      rfps: sections.map((s) => ({
        rfp: s.name,
        rfp_due: s.due,
        documents: s.docs.map((d) => ({ title: d.doc.title, answered: d.answered, of: d.total, waiting: d.open, opens: `${base}?doc=${d.doc.expert_document_id}` })),
        waiting: s.todo.map(item),
        done_in_last_30_days: s.done.map(item),
      })),
    };
  },
});
