import Link from "next/link";
import { label } from "@/components/rfp/labels";
import type { LossTheme, WinningItem } from "@/lib/outcomes/lessons";
import type { TrackRecord } from "@/lib/outcomes/outcomes";
import { lastBidPhrase, type LastBid } from "@/lib/write/last-time";

const THEME: Record<LossTheme, string> = {
  price: "price",
  incumbent: "the incumbent",
  experience: "experience or references",
  compliance: "compliance",
  approach: "the approach",
  other: "other reasons",
};

/** Library titles are often the question itself: drop the closing stop and keep it to a line. */
const shortTitle = (t: string) => {
  const s = t.trim().replace(/[.\s]+$/, "");
  return s.length > 70 ? `${s.slice(0, s.lastIndexOf(" ", 68) > 40 ? s.lastIndexOf(" ", 68) : 68)}…` : s;
};

export interface Lessons {
  lost: number;
  themes: Array<{ theme: LossTheme; count: number }>;
  material: WinningItem[];
}

const count = (c: { won: number; lost: number; other: number }) => {
  const parts = [`${c.won} won`, `${c.lost} lost`];
  if (c.other) parts.push(`${c.other} other`);
  return parts.join(", ");
};

/** Past bids with this issuer or in this line of business, from the post-mortems. The package's model reads the same record. */
/** Audit IX-41: the last bid with this client, moved here from the RFP header. */
function LastTime({ bid }: { bid: LastBid }) {
  return (
    <p className="text-table text-pretty">
      <span className="text-muted-foreground">Last time: </span>
      <Link href={`/rfps/${bid.rfp_id}`} className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
        {bid.rfp_name}
      </Link>
      <span className="text-muted-foreground tabular-nums">
        {" "}
        · {lastBidPhrase(bid)}
        {bid.awarded_to ? ` · awarded to ${bid.awarded_to}` : ""}
      </span>
    </p>
  );
}

export function TrackRecordList({ record, lineOfBusiness, lessons, lastBid }: { record: TrackRecord; lineOfBusiness: string; lessons?: Lessons; lastBid?: LastBid | null }) {
  const lost = lessons?.lost ?? 0;
  if (record.lines.length === 0) {
    return (
      <div className="flex flex-col gap-2">
        {lastBid && <LastTime bid={lastBid} />}
        <p className="text-table text-pretty text-muted-foreground">No past outcome is on record for this issuer or {lineOfBusiness}. Outcomes and debriefs recorded at Debrief show up here for the next bid.</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {lastBid && <LastTime bid={lastBid} />}
      <p className="text-table text-muted-foreground tabular-nums">
        This issuer: {count(record.issuer)} · {lineOfBusiness}: {count(record.line_of_business)}
      </p>
      {lessons && (lessons.themes.length > 0 || lessons.material.length > 0) && (
        <div className="flex flex-col gap-1 rounded-sm bg-surface-subtle px-3 py-2 text-table text-pretty">
          {lessons.themes.length > 0 && (
            <p>
              {lost === 1 ? "The loss was on " : `The ${lost} losses were on `}
              {lessons.themes.map((t, i) => (
                <span key={t.theme}>
                  {i > 0 ? (i === lessons.themes.length - 1 ? " and " : ", ") : ""}
                  {THEME[t.theme]}
                  {lost > 1 && <span className="text-muted-foreground tabular-nums"> ({t.count})</span>}
                </span>
              ))}
              .
            </p>
          )}
          {lessons.material.length > 0 && (
            <p>
              <span className="text-muted-foreground">The wins drew on </span>
              {lessons.material.map((m, i) => (
                <span key={m.content_item_id}>
                  {i > 0 ? (i === lessons.material.length - 1 ? " and " : ", ") : ""}
                  <Link href={`/content/${m.content_item_id}`} title={m.title} className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
                    {shortTitle(m.title)}
                  </Link>
                  {m.wins > 1 && <span className="text-muted-foreground tabular-nums"> ({m.wins} wins)</span>}
                </span>
              ))}
              {lessons.material.at(-1)!.wins > 1 || !shortTitle(lessons.material.at(-1)!.title).endsWith("…") ? "." : ""}
            </p>
          )}
        </div>
      )}
      <ul className="flex flex-col gap-2 text-table">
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
