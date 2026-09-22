import Link from "next/link";
import { StateChip } from "./chips";
import { formatDeadline } from "./dates";
import { label } from "./labels";

export interface RfpRow {
  rfp_id: string;
  rfp_name: string;
  issuer_name: string;
  owner_name: string | null;
  lead_name: string | null;
  lifecycle_state: string;
  support_tier: string | null;
  submission_deadline: string | null;
  submission_timezone: string | null;
  next_action: string | null;
  next_action_due_at: string | null;
  blocker: string | null;
  package_completeness_state: string;
}

const TH = "px-3 py-2 text-left text-xs font-semibold uppercase text-muted-foreground whitespace-nowrap";
const TD = "px-3 py-3 align-top text-[15px]";

/** Every field a backup person needs to answer where / who / next / blocked (plan §2b.8). */
export function RfpTable({ rows }: { rows: readonly RfpRow[] }) {
  return (
    <table className="w-full min-w-[1100px] border-collapse">
      <caption className="sr-only">RFPs in deadline-risk order</caption>
      <thead>
        <tr className="border-b border-border">
          <th scope="col" className={TH}>Name</th>
          <th scope="col" className={TH}>Issuer</th>
          <th scope="col" className={TH}>Owner</th>
          <th scope="col" className={TH}>Lead</th>
          <th scope="col" className={TH}>State</th>
          <th scope="col" className={TH}>Tier</th>
          <th scope="col" className={TH}>Deadline</th>
          <th scope="col" className={TH}>Next action</th>
          <th scope="col" className={TH}>Next due</th>
          <th scope="col" className={TH}>Blocker</th>
          <th scope="col" className={TH}>Package</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.rfp_id} className="border-b border-border last:border-0 hover:bg-muted/60">
            <th scope="row" className={`${TD} text-left font-semibold`}>
              <Link
                href={`/rfps/${row.rfp_id}`}
                className="rounded-sm text-foreground underline-offset-4 outline-offset-2 hover:text-accent-strong hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              >
                {row.rfp_name}
              </Link>
            </th>
            <td className={TD}>{row.issuer_name}</td>
            <td className={`${TD} text-muted-foreground`}>{row.owner_name ?? "Unassigned"}</td>
            <td className={`${TD} text-muted-foreground`}>{row.lead_name ?? "Unassigned"}</td>
            <td className={TD}><StateChip state={row.lifecycle_state} /></td>
            <td className={TD}>{row.support_tier ? label(row.support_tier) : <span className="text-muted-foreground">Not assigned</span>}</td>
            <td className={`${TD} whitespace-nowrap tabular-nums`}>{formatDeadline(row.submission_deadline, row.submission_timezone)}</td>
            <td className={TD}><span className="line-clamp-2">{row.next_action ?? <span className="text-muted-foreground">None set</span>}</span></td>
            <td className={`${TD} whitespace-nowrap tabular-nums text-muted-foreground`}>
              {formatDeadline(row.next_action_due_at, null)}
            </td>
            <td className={TD}>
              {row.blocker ? (
                <span className="inline-flex items-center rounded-sm bg-gov-blocked px-2 py-0.5 text-xs font-semibold text-gov-blocked-foreground">
                  {row.blocker}
                </span>
              ) : (
                <span className="text-muted-foreground">None</span>
              )}
            </td>
            <td className={`${TD} text-muted-foreground`}>{label(row.package_completeness_state)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
