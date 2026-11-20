import Link from "@/components/ui/link";
import { Card } from "@/components/tsi/card";
import { batchSummary, type CarryKind } from "@/lib/library/carry";
import type { ContradictionRead, LoopHealth } from "@/lib/library/loop-health";
import { LINK_INLINE as LINK } from "@/components/tsi/text-link";
import { shortDate } from "./labels";


function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-x-4 gap-y-0.5 px-4 py-3 @md:grid-cols-[14rem_minmax(0,1fr)]">
      <dt className="text-meta text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-table text-pretty tabular-nums">{children}</dd>
    </div>
  );
}

/**
 * D-226 step 6. Whether the library is getting better from RFP approvals: what it took, what
 * people took back, the approvals still made by hand, and what may contradict another entry.
 * Nothing shows until the library has taken something or a person approved an entry by hand.
 */
export function LoopHealthCard({ health: h, lastRead }: { health: LoopHealth; lastRead: { at: string; read: ContradictionRead } | null }) {
  const kinds: CarryKind[] = [...Array<CarryKind>(h.taken.revise).fill("revise"), ...Array<CarryKind>(h.taken.add).fill("add"), ...Array<CarryKind>(h.taken.recheck).fill("recheck")];
  const changed = h.taken.revise + h.taken.add;
  if (!kinds.length && !h.by_hand) return null;
  const changes = `${changed} ${changed === 1 ? "change" : "changes"}`;
  return (
    <Card id="loop-health" title="How the library is learning" meta={`Last ${h.days} days`}>
      <dl className="@container divide-y divide-divider">
        <Row label="Taken from RFP approvals">{kinds.length ? batchSummary(kinds.map((kind) => ({ kind }))) : "Nothing yet"}</Row>
        <Row label="Taken back">{!changed ? "Nothing to take back" : h.taken_back ? `${h.taken_back} of the ${changes}` : `None of the ${changes}`}</Row>
        <Row label="Approved in the library by hand">{h.by_hand ? `${h.by_hand} ${h.by_hand === 1 ? "entry" : "entries"}` : "None"}</Row>
        <Row label="May contradict another entry">
          <span className="flex flex-col gap-0.5">
            {h.conflicts ? (
              <span>
                {h.conflicts} of the {changes} ·{" "}
                <Link href={h.conflicts === 1 && h.conflict_id ? `/content/${h.conflict_id}` : "/content?cleanup=conflict"} className={LINK}>
                  {h.conflicts === 1 ? "Go to it" : "Go to them"}
                </Link>
              </span>
            ) : (
              <span>{changed ? `None of the ${changes}` : "None"}</span>
            )}
            <span className="text-meta text-muted-foreground">{!lastRead
                ? "Checked once a week."
                : lastRead.read.failed && lastRead.read.failed >= lastRead.read.judge_calls
                  ? `The check on ${shortDate(lastRead.at)} could not run.`
                  : `Last checked ${shortDate(lastRead.at)}.`}</span>
          </span>
        </Row>
        <Row label="Overdue for a recheck">
          {h.overdue ? (
            <Link href="/content?queue=expiring" className={LINK}>
              {h.overdue} approved {h.overdue === 1 ? "entry" : "entries"}
            </Link>
          ) : (
            "None"
          )}
        </Row>
      </dl>
    </Card>
  );
}
