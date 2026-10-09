import Link from "next/link";
import { label } from "@/components/rfp/labels";
import { count } from "@/lib/format/count";
import { pickedThemes, type LossTheme, type WinningItem } from "@/lib/outcomes/lessons";
import type { TrackRecord, TrackRecordLine } from "@/lib/outcomes/outcomes";
import { COUNTED_OUTCOMES, LOSS_THEME_WORDS } from "@/lib/outcomes/loss-themes";
import { SHARED_QUESTIONS_MIN } from "@/lib/outcomes/similar";
import { lastBidPhrase, type LastBid } from "@/lib/write/last-time";
import { Tip } from "@/components/tsi/tip";

const LINK = "rounded-xs text-link underline decoration-link/40 underline-offset-2 outline-none hover:decoration-link focus-visible:focus-ring";

/** Library titles are often the question itself: drop the closing stop and keep it to a line. */
const shortTitle = (t: string) => {
  const s = t.trim().replace(/[.\s]+$/, "");
  return s.length > 70 ? `${s.slice(0, s.lastIndexOf(" ", 68) > 40 ? s.lastIndexOf(" ", 68) : 68)}…` : s;
};

/** "price, the incumbent and compliance". */
const listed = (words: string[]) => (words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

export interface Lessons {
  lost: number;
  themes: Array<{ theme: LossTheme; count: number }>;
  material: WinningItem[];
}

/** Why a bid counts as similar, in the words the rule uses (outcomes/similar.ts). */
function likeness(l: TrackRecordLine, questions: number): string {
  const parts = [l.same_issuer && "same buyer", l.same_line && "same line of business", l.same_entity && !l.same_line && "same entity", l.same_type && "same RFP type"].filter(Boolean) as string[];
  if (l.shared_questions > 0) parts.push(`${l.shared_questions} of ${questions} questions asked`);
  return parts.join(", ");
}

/** Audit IX-41: the last bid with this client, moved here from the RFP header. */
function LastTime({ bid }: { bid: LastBid }) {
  return (
    <p className="text-table text-pretty">
      <span className="text-muted-foreground">Last time: </span>
      <Link href={`/rfps/${bid.rfp_id}`} className={LINK}>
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

/**
 * AI plan 6.1. Past bids like this one, from the app's post-mortems and the CRM pipeline (D-082):
 * how many, since when, how many won, then the closest few with their outcome, why they were lost,
 * and the answers they used. The sample size is always the first thing said. No odds, no model.
 */
export function TrackRecordList({ record, lineOfBusiness, lessons, lossThemes, lastBid }: { record: TrackRecord; lineOfBusiness: string; lessons?: Lessons; lossThemes?: Record<string, LossTheme[]>; lastBid?: LastBid | null }) {
  const lost = lessons?.lost ?? 0;
  const n = record.all.won + record.all.lost;
  if (record.lines.length === 0) {
    return (
      <div className="flex flex-col gap-2">
        {lastBid && <LastTime bid={lastBid} />}
        <p className="text-table text-pretty text-muted-foreground">No past win or loss is like this one yet: none to this buyer, in {lineOfBusiness}, or asking the same questions. {COUNTED_OUTCOMES}</p>
      </div>
    );
  }
  const buyer = record.issuer.won + record.issuer.lost;
  return (
    <div className="flex flex-col gap-2">
      {lastBid && <LastTime bid={lastBid} />}
      <p className="text-table text-pretty tabular-nums">
        <span className="font-semibold">
          {count(n, "similar bid")}
          {record.since ? ` since ${record.since}` : ""}, {record.all.won} won
        </span>
        <span className="text-muted-foreground">
          {record.all.lost ? ` · ${record.all.lost} lost` : ""}
          {buyer > 0 ? ` · ${buyer} with this buyer, ${record.issuer.won} won` : ""}
        </span>
      </p>
      {lessons && (lessons.themes.length > 0 || lessons.material.length > 0) && (
        <div className="flex flex-col gap-1 rounded-sm bg-surface-subtle px-3 py-2 text-table text-pretty">
          {lessons.themes.length > 0 && (
            <p>
              {lost === 1 ? "The loss was on " : `The ${lost} losses were on `}
              {lessons.themes.map((t, i) => (
                <span key={t.theme}>
                  {i > 0 ? (i === lessons.themes.length - 1 ? " and " : ", ") : ""}
                  {LOSS_THEME_WORDS[t.theme]}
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
                  <Tip text={m.title}><Link href={`/content/${m.content_item_id}`} className={LINK}>
                    {shortTitle(m.title)}
                  </Link></Tip>
                  {m.wins > 1 && <span className="text-muted-foreground tabular-nums"> ({m.wins} wins)</span>}
                </span>
              ))}
              {lessons.material.at(-1)!.wins > 1 || !shortTitle(lessons.material.at(-1)!.title).endsWith("…") ? "." : ""}
            </p>
          )}
        </div>
      )}
      <ul className="flex flex-col gap-2.5 text-table">
        {record.lines.map((l) => {
          const themes = l.final_outcome === "lost" ? (lossThemes?.[l.rfp_id] ?? []) : [];
          const why = pickedThemes(l.reason).note;
          return (
            <li key={l.rfp_id} className="flex flex-col gap-0.5">
              <span>
                <Link href={`/rfps/${l.rfp_id}`} className={LINK}>
                  {l.rfp_name}
                </Link>
                <span className="text-muted-foreground">
                  {" "}
                  · {label(l.final_outcome)}
                  {themes.length > 0 && ` on ${listed(themes.map((t) => LOSS_THEME_WORDS[t]))}`}
                  {l.at ? ` · ${l.at.slice(0, 4)}` : ""}
                  {l.awarded_to ? ` · awarded to ${l.awarded_to}` : ""}
                </span>
              </span>
              <span className="text-meta text-muted-foreground">
                {likeness(l, record.questions)}
                {" · "}
                {l.answers > 0 ? (
                  <Link href={`/rfps/${l.rfp_id}/submission/debrief#d-answers`} className={LINK}>
                    {count(l.answers, "answer")} used
                  </Link>
                ) : l.from_crm ? (
                  "from the CRM, no answers on file"
                ) : (
                  "no approved answers on file"
                )}
              </span>
              {why && <span className="text-pretty text-muted-foreground">Why: {why}</span>}
              {l.what_to_change && <span className="text-pretty">What to change: {l.what_to_change}</span>}
            </li>
          );
        })}
      </ul>
      <p className="text-meta text-pretty text-tertiary">
        Similar means the same buyer, the same line of business, or {SHARED_QUESTIONS_MIN} or more of the same questions. {COUNTED_OUTCOMES} Closest first{n > record.lines.length ? `; ${record.lines.length} of ${n} shown` : ""}.
      </p>
    </div>
  );
}
