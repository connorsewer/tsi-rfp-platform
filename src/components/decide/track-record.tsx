import Link from "next/link";
import { label } from "@/components/rfp/labels";
import type { TrackRecord } from "@/lib/outcomes/outcomes";

const count = (c: { won: number; lost: number; other: number }) => {
  const parts = [`${c.won} won`, `${c.lost} lost`];
  if (c.other) parts.push(`${c.other} other`);
  return parts.join(", ");
};

/** Past bids with this issuer or in this line of business, from the post-mortems. The package's model reads the same record. */
export function TrackRecordList({ record, lineOfBusiness }: { record: TrackRecord; lineOfBusiness: string }) {
  if (record.lines.length === 0) {
    return <p className="text-[13px] text-pretty text-muted-foreground">No past outcome is on record for this issuer or {lineOfBusiness}. Outcomes and debriefs recorded on Submit show up here for the next bid.</p>;
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[13px] text-muted-foreground tabular-nums">
        This issuer: {count(record.issuer)} · {lineOfBusiness}: {count(record.line_of_business)}
      </p>
      <ul className="flex flex-col gap-2 text-[13px]">
        {record.lines.map((l) => (
          <li key={l.rfp_id} className="flex flex-col gap-0.5">
            <span>
              <Link href={`/rfps/${l.rfp_id}/submission/debrief`} className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
                {l.rfp_name}
              </Link>
              <span className="text-muted-foreground">
                {" "}
                · {label(l.final_outcome)}
                {l.same_issuer ? " · same issuer" : ""}
                {l.awarded_to ? ` · awarded to ${l.awarded_to}` : ""}
              </span>
            </span>
            {l.reason && <span className="text-pretty text-muted-foreground">Why: {l.reason}</span>}
            {l.what_to_change && <span className="text-pretty">What to change: {l.what_to_change}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
