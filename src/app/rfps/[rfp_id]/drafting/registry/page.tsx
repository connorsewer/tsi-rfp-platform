import Link from "next/link";
import { PendingApprovalChip } from "@/components/rfp/chips";
import { PageHeader, Panel } from "@/components/rfp/page-header";
import { getDb } from "@/lib/domain/db";
import { registryOverlayView } from "@/lib/governance/registry";

export const metadata = { title: "Facts registry · TSI RFX platform" };
export const dynamic = "force-dynamic";

const TH = "px-3 py-2 text-left text-xs font-semibold uppercase text-muted-foreground whitespace-nowrap";
const TD = "px-3 py-3 align-top text-[15px]";

export default async function FactsRegistryPage({ params }: PageProps<"/rfps/[rfp_id]/drafting/registry">) {
  const { rfp_id } = await params;
  const rows = registryOverlayView(getDb());
  const pending = rows.filter((r) => r.pending_sign_off);

  return (
    <>
      <PageHeader
        title="Facts registry"
        lede={`The only place a reusable number comes from. ${rows.length} facts${pending.length ? `, ${pending.length} of them waiting on a person` : ""}. A number that is not here comes back amber: not wrong, not verified.`}
        actions={
          <Link
            href={`/rfps/${rfp_id}/drafting`}
            className="rounded-sm text-sm font-semibold underline underline-offset-4 outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
          >
            Back to drafting
          </Link>
        }
      />

      <Panel className="overflow-x-auto" scrollLabel="Facts registry table">
        <table className="w-full min-w-[900px] border-collapse">
          <caption className="sr-only">Canonical facts with their value, source and the rows an overlay supersedes</caption>
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className={TH}>Fact</th>
              <th scope="col" className={TH}>Value</th>
              <th scope="col" className={TH}>Source</th>
              <th scope="col" className={TH}>Proof status</th>
              <th scope="col" className={TH}>Supersedes</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.fact_id} className="border-b border-border last:border-0">
                <th scope="row" className={`${TD} font-semibold`}>
                  {row.label}
                  {row.unit && <span className="block text-xs font-medium text-muted-foreground">{row.unit}</span>}
                </th>
                <td className={`${TD} max-w-[26rem] text-pretty tabular-nums`}>{row.value_text}</td>
                <td className={TD}>
                  {row.source}
                  {row.note && <span className="block max-w-[20rem] text-pretty text-xs text-muted-foreground">{row.note}</span>}
                </td>
                <td className={TD}>{row.pending_sign_off ? <PendingApprovalChip /> : row.governance}</td>
                <td className={`${TD} max-w-[22rem] text-pretty text-sm text-muted-foreground`}>
                  {row.supersedes ? (
                    <>Replaces the registry row, which says {row.supersedes.value_text}.</>
                  ) : row.superseded_by ? (
                    <>Superseded for the demo by {row.superseded_by.value_text}.</>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </>
  );
}
