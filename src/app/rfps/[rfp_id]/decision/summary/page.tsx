import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { CrmNote } from "@/components/go-no-go/crm-note";
import { ShareSummary, SharedLinks } from "@/components/go-no-go/share-summary";
import { MakeSummaryButton, PrintSummaryButton } from "@/components/go-no-go/summary-actions";
import { SummaryDocument, SummaryPrintStyle } from "@/components/go-no-go/summary-document";
import { FileText } from "lucide-react";
import { Quiet } from "@/components/decide/section";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/tsi/card";
import { PageFrame } from "@/components/tsi/page-header";
import { TextLink } from "@/components/tsi/text-link";
import { canMakeGoNoGo } from "@/lib/decide/go-no-go";
import { getDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { takesWord } from "@/lib/export/takes-word";
import { previewGoNoGoNote } from "@/lib/go-no-go/crm-note";
import { goNoGoLinks } from "@/lib/go-no-go/share";
import { latestGoNoGo } from "@/lib/go-no-go/store";
import { summaryWords } from "@/lib/go-no-go/words";
import { me } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { makeGoNoGoAct, noteGoNoGoAct, shareGoNoGoAct, unshareGoNoGoAct } from "./actions";
import { peopleNames } from "@/lib/people/roster";

export const metadata = { title: "Go/no-go summary · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * Triage › Decision › Go/no-go summary: one page for a sales or executive reader, recommendation
 * first, made from what triage already holds (design: project file go-no-go-brief/design.md).
 * The page shows the newest frozen version; Make or Refresh freezes another. It calls no model,
 * and it never runs the decision package: that button stays on Decision, because it spends.
 */
export default async function GoNoGoPage({ params }: PageProps<"/rfps/[rfp_id]/decision/summary">) {
  const zone = await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) notFound();
  const signed = await me();
  const canMake = signed.role !== "viewer" && canMakeGoNoGo(db, rfp_id);
  const latest = latestGoNoGo(db, rfp_id);
  const roster = peopleNames(db);
  const name = (id: string) => actorName(id, roster);
  const make = makeGoNoGoAct.bind(null, rfp_id);

  if (!latest) {
    return (
      <PageFrame width="wide">
        <Card id="gng-h" title="Go/no-go summary" className="max-w-[68ch]" bodyClassName="flex flex-col gap-3 p-4">
          <Quiet>
            One page for sales and leadership: the recommendation or decision first, then fit, value, risks, effort and what&rsquo;s still open, each line with the page it came from. It&rsquo;s made from the decision package and the RFP&rsquo;s records, with no AI run of its own.
          </Quiet>
          {canMakeGoNoGo(db, rfp_id) ? (
            canMake ? (
              <div>
                <MakeSummaryButton make={make} label="Make summary" />
              </div>
            ) : (
              <Quiet>No summary has been made yet. A writer can make one.</Quiet>
            )
          ) : (
            <Quiet>
              It opens once the decision package is made or a decision is recorded. <TextLink href={`/rfps/${rfp_id}/decision`}>Go to Decision</TextLink>
            </Quiet>
          )}
        </Card>
      </PageFrame>
    );
  }

  const words = summaryWords(latest.summary, { at: latest.made_at, by: latest.made_by }, name, zone);
  // Sharing stays open on a closed RFP: a no pursue's summary is still worth reading (D-181).
  const writes = signed.role !== "viewer";
  const directory = db.select({ id: people.person_id, name: people.name, department: people.department }).from(people).orderBy(people.name).all();
  // D-179: the exact note, drawn here so a writer reads it before anything goes; or why none can go.
  const note = writes ? previewGoNoGoNote(db, { rfp_id, sequence: latest.sequence }) : null;
  const links = goNoGoLinks(db, rfp_id).map((l) => ({ ...l, made: name(l.made_by), newer: l.sequence !== null && l.sequence < latest.sequence }));
  return (
    <PageFrame width="wide">
      <SummaryPrintStyle />
      <div className="flex flex-col gap-card-gap">
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          {canMake && <MakeSummaryButton make={make} label="Refresh" hint="Makes a new version from the records as they stand. Anything already shared keeps its own." />}
          {takesWord(signed.role) && (
            <a href={`/rfps/${rfp_id}/decision/summary/file?v=${latest.sequence}`} download className={buttonVariants({ variant: "ghost" })}>
              <FileText aria-hidden />
              Download Word
            </a>
          )}
          <PrintSummaryButton />
          {!takesWord(signed.role) && <Quiet>A Word copy is for writers and super admins; Print or save as PDF gives the same page.</Quiet>}
        </div>
        <SummaryDocument words={words} cites="link" />
        <Card id="gng-share" title="Share" className="max-w-[68ch] print:hidden" bodyClassName="flex flex-col gap-3 p-4">
          <Quiet>A read-only link to this version for someone on the People list, to open on any device with no account. It shows the summary and nothing else.</Quiet>
          {writes ? <ShareSummary people={directory} sequence={latest.sequence} share={shareGoNoGoAct.bind(null, rfp_id)} /> : <Quiet>A writer or super admin makes or withdraws a link.</Quiet>}
          <SharedLinks links={links} withdraw={writes ? unshareGoNoGoAct.bind(null, rfp_id) : null} />
        </Card>
        {note && (
          <Card id="gng-crm" title="Add to the CRM" className="max-w-[68ch] print:hidden" bodyClassName="flex flex-col gap-3 p-4">
            <Quiet>A note on the RFP&rsquo;s CRM record with this summary and a link back here. It sits beside earlier notes and changes no CRM field.</Quiet>
            {note.ok ? (
              <CrmNote
                title={note.preview.title}
                body={note.preview.body}
                before={note.preview.before}
                hasDeal={!!note.preview.targets.deal_id}
                sequence={latest.sequence}
                add={noteGoNoGoAct.bind(null, rfp_id)}
              />
            ) : (
              <Quiet>{note.message}</Quiet>
            )}
          </Card>
        )}
      </div>
    </PageFrame>
  );
}
