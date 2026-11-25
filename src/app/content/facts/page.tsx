import { mayEdit } from "@/lib/auth/may";
import { LibraryFactsView } from "@/components/write/library-facts-view";
import { registryFacts } from "@/lib/facts/registry-facts";
import { libraryFactRows } from "@/lib/facts/registry-rows";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { factProposals } from "@/lib/facts/proposals";
import { factValues, openFactRequests } from "@/lib/facts/fact-home";
import { AddFact } from "@/components/write/add-fact";
import { FactAsks } from "@/components/write/fact-asks";
import { shownMe } from "@/lib/shell/me";
import { peopleWhoLeft } from "@/lib/people/directory";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { monthDay, monthDayYear } from "@/lib/format/date";
import { FixWording, type FixGroup } from "@/components/write/fix-wording";
import { inlineDiff, previewFactWording } from "@/lib/library/fact-wording";
import { APPROVED_TRUST } from "@/lib/domain/trust-sets";
import { AddCertification, DeletedCertifications } from "@/components/write/certification-tools";
import { deletedCertifications } from "@/lib/facts/delete";
import { STANDARDS } from "@/lib/governance/standards";

export const metadata = { title: "Facts · Library · Signet" };
export const dynamic = "force-dynamic";

/**
 * D-101. The facts registry for the whole library: every fact, who keeps it true, when it was
 * last said to hold, and the facts the library states that the registry doesn't hold yet. The
 * RFP's Write › Facts registry tab is the same table, opened on that RFP's facts.
 */
export default async function LibraryFactsPage() {
  await showViewerTimes();
  const db = getDb();
  const rows = libraryFactRows(db);
  const left = peopleWhoLeft(db);
  const roster = db.select({ person_id: people.person_id, name: people.name }).from(people).orderBy(people.name).all().filter((p) => !left.has(p.person_id));
  const me = await shownMe();
  // D-536: anyone who edits keeps facts here: owner, check, cycle, a new fact, Fix wording. A viewer reads them.
  const edits = mayEdit(me.role);
  // D-379: the answers whose wording a confirmed fact's rules would change.
  const fix: FixGroup[] = edits
    ? previewFactWording(db).groups.map((g) => ({
        fact_id: g.fact_id,
        title: g.label,
        keeper: g.owner,
        confirmed: `Confirmed by ${g.confirmed_by}${g.checked_at ? `, ${sameYear(g.checked_at) ? monthDay(g.checked_at) : monthDayYear(g.checked_at)}` : ""}`,
        items: g.items.map((i) => ({
          id: i.id,
          title: i.title,
          used: usedWords(i.usage_count),
          canada: /\bcanad/i.test(i.title),
          approved: (APPROVED_TRUST as readonly string[]).includes(i.trust_status),
          sent_before: i.sent_before,
          lines: i.changes.map((c) => inlineDiff(c.before, c.after)),
        })),
        left: g.left,
      }))
    : [];
  // D-553: the standards with no fact yet, for "Add a certification"; deleted ones keep Put back after the toast.
  const kept = new Set(rows.flatMap((r) => (r.certification ? [r.certification.standard] : [])));
  const addable = STANDARDS.filter((s) => !kept.has(s.key)).map((s) => ({ key: s.key, name: s.name, versioned: !!s.versioned }));
  const deleted = edits ? deletedCertifications(db).filter((d) => !rows.some((r) => r.label === d.name)) : [];
  const certifications = {
    add: edits ? <AddCertification standards={addable} /> : undefined,
    foot: deleted.length ? <DeletedCertifications deleted={deleted} /> : undefined,
  };
  // The table fills the pane, as the Library table does, so fact names and values stop truncating early.
  return (
    <PageFrame width="full" className="gap-0">
      <PageHeader title="Facts" meta={registryFacts(rows)} />
      <FixWording groups={fix} actorName={me.name} />
      {/* The registry view brings its own 24 px gutter (it fills the RFP pane edge to edge), so it bleeds to the frame's edge here, as the RFP list does. The bleed is #main's own gutter (--page-gutter), so the page never scrolls sideways at any width. */}
      <div className="-mx-(--page-gutter) flex min-h-0 flex-1 flex-col">
        <LibraryFactsView summary="none" canEdit={edits} certifications={certifications} rows={rows} proposals={factProposals(db)} people={roster} add={edits && <AddFact people={roster} />} asks={<FactAsks key="asks" canAdd={edits} requests={openFactRequests(db)} values={factValues(db, null)} />} />
      </div>
    </PageFrame>
  );
}

/** Responsive's count of uses, in words. */
function usedWords(n: number | null): string | null {
  if (!n) return null;
  return n === 1 ? "used once" : n === 2 ? "used twice" : `used ${n.toLocaleString("en-US")} times`;
}

const sameYear = (iso: string) => new Date(iso).getUTCFullYear() === new Date().getUTCFullYear();
