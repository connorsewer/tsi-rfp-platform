import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { shownMe } from "@/lib/shell/me";
import { hiddenRfp } from "@/lib/shell/missing";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { cn } from "@/lib/utils";
import { ExpertPageCopy } from "@/components/people/expert-link-control";
import { pageSummary } from "@/lib/review/expert-page";
import { copyExpertLinkAction, newExpertPageAction, stopExpertPageAction } from "../../../settings/people/actions";
import { ExpertPagePreview } from "../../../r/[token]/expert-link-view";
import { Frame, LockedBanner, Notice } from "../../../r/[token]/frame";

export const metadata = { title: "Expert page · Signet" };
export const dynamic = "force-dynamic";

/**
 * D-341. "See their page": the page an expert sees on their link, read inside Signet by a writer or a super
 * admin. It needs no link, so it works whether the expert's link opens or not, and it records nothing.
 * Nothing on it can be answered; the expert answers on their own link.
 */
export default async function ExpertPageView({ params, searchParams }: PageProps<"/people/[person_id]/expert-page">) {
  await showViewerTimes();
  const { person_id } = await params;
  const { entry, doc } = await searchParams;
  const db = getDb();
  const person = db.select({ id: people.person_id, name: people.name }).from(people).where(eq(people.person_id, person_id)).get();
  if (!person) notFound();
  const me = await shownMe();
  if (me.role === "viewer") {
    return (
      <Frame kind="Expert page">
        <Notice title="Your role cannot see expert pages.">Ask a writer or a super admin if you need to see what an expert was sent.</Notice>
      </Frame>
    );
  }
  const base = `/people/${person.id}/expert-page`;
  const summary = pageSummary(db, person.id);
  return (
    <>
      <LockedBanner text={`You are seeing what ${person.name} sees on their expert link. You cannot answer here.`}>
        <ExpertPageCopy personId={person.id} name={person.name} opens={summary.state === "open" || summary.rfp_links > 0} waiting={summary.waiting} make={newExpertPageAction} stop={stopExpertPageAction} copy={copyExpertLinkAction} />
        <a href="/people#expert-links-h" className={cn(LINK_ALONE, "text-table")}>
          Back to People
        </a>
      </LockedBanner>
      <ExpertPagePreview
        db={db}
        person_id={person.id}
        base={base}
        entry={typeof entry === "string" ? entry : null}
        doc={typeof doc === "string" ? doc : null}
        // D-132: a practice RFP shows only to the person working it, here as on its own pages.
        hidden={(rfp_id) => hiddenRfp(db, rfp_id, me.actorId)}
        locked={`${person.name} answers on their expert link. Their answers show here as soon as they send them.`}
      />
    </>
  );
}
