import { desc } from "drizzle-orm";
import { EmptyState, PageHeader, Panel } from "@/components/rfp/page-header";
import { TrustChip } from "@/components/rfp/chips";
import { label } from "@/components/rfp/labels";
import { getDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";

export const metadata = { title: "Library · TSI RFX platform" };
export const dynamic = "force-dynamic";

const TH = "px-3 py-2 text-left text-xs font-semibold uppercase text-muted-foreground whitespace-nowrap";
const TD = "px-3 py-3 align-top text-[15px]";

export default async function LibraryPage() {
  const db = getDb();
  const rows = await db.select().from(content_items).orderBy(desc(content_items.usage_count)).limit(50).all();

  return (
    <>
      <PageHeader title="Library" lede="Reusable answers and facts. Trust status shows on every item; imported content reads as not approved until a person reviews it." />
      <Panel className="overflow-x-auto" scrollLabel="Library items table">
        {rows.length === 0 ? (
          <EmptyState
            title="Library is empty"
            body="The retrieve module fills this from the Responsive export and the knowledge base. Nothing to review yet."
          />
        ) : (
          <table className="w-full min-w-[900px] border-collapse">
            <caption className="sr-only">Library items, most used first</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={TH}>Title</th>
                <th scope="col" className={TH}>Type</th>
                <th scope="col" className={TH}>Trust status</th>
                <th scope="col" className={TH}>Used</th>
                <th scope="col" className={TH}>Origin</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.content_item_id} className="border-b border-border last:border-0">
                  <th scope="row" className={`${TD} max-w-md text-left font-semibold`}>{row.title}</th>
                  <td className={`${TD} text-muted-foreground`}>{label(row.content_type)}</td>
                  <td className={TD}><TrustChip status={row.trust_status} /></td>
                  <td className={`${TD} tabular-nums`}>{row.usage_count ?? 0}</td>
                  <td className={`${TD} text-muted-foreground`}>{label(row.origin)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}
