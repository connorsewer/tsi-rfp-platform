import Link from "@/components/ui/link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead } from "@/components/ui/table";
import { monthDayTime } from "@/lib/format/date";
import { usdFine } from "@/lib/format/money";
import type { AskTrace, TracedTool, TracedTurn, TurnStatus } from "@/lib/ask/trace";
import { matchRoute } from "@/lib/ask/view";
import { VIEWS } from "@/lib/ask/views";
import { rfpShortName } from "@/lib/rfp/short-name";

/**
 * A super admin's trace of Ask on Settings › System. A row per turn: whose,
 * when and where, then the tools it called (failures called out) under it; steps, cost and how it
 * ended beside it. Never what was asked or answered; a shared conversation's question is the one
 * exception.
 */

export const ENDED: Record<TurnStatus, string> = {
  running: "Running",
  done: "Done",
  paused: "Paused",
  stopped: "Stopped",
  interrupted: "Interrupted",
  needs_you: "Needs you",
  over_allowance: "Over allowance",
  failed: "Failed",
};

/** Each tool as a count of what it did: "4 page reads". */
const NOUN: Record<string, [one: string, many: string]> = {
  page_read: ["page read", "page reads"],
  page_open: ["page linked", "pages linked"],
  app_search: ["app search", "app searches"],
  library_search: ["library search", "library searches"],
  file_read: ["file read", "file reads"],
  spend_mine: ["spend check", "spend checks"],
  ask_clarify: ["question back", "questions back"],
};

/** "4 page reads". */
export const toolCount = (tool: string, calls: number) => {
  const [one, many] = NOUN[tool] ?? [tool, tool];
  return `${calls} ${calls === 1 ? one : many}`;
};

const toolWords = (t: TracedTool) => toolCount(t.tool, t.calls);

/** The page's name, as the app titles it, or its path when no view knows it. */
function pageName(path: string | null): string | null {
  if (!path) return null;
  return VIEWS.find((v) => matchRoute(v.route, path))?.title ?? path;
}

function where(t: TracedTurn): string {
  const page = pageName(t.path);
  if (!t.rfp) return page ?? "Across RFPs";
  return [rfpShortName(t.rfp), page && page !== t.rfp.rfp_name ? page : null].filter(Boolean).join(" · ");
}

/** "12 turns this week · $0.84 · 1 failed". */
export function traceSummary(trace: AskTrace): string {
  if (!trace.turns) return "No turns this week";
  const off = (["failed", "interrupted", "over_allowance"] as const).map((s) => (trace.by_status[s] ? `${trace.by_status[s]} ${ENDED[s].toLowerCase()}` : null));
  return [`${trace.turns} ${trace.turns === 1 ? "turn" : "turns"} this week`, usdFine(trace.usd), ...off].filter(Boolean).join(" · ");
}

export function TraceTable({ trace }: { trace: AskTrace }) {
  if (!trace.latest.length) return <p className="text-table text-muted-foreground">No one has asked Signet anything this week.</p>;
  return (
    <>
      <Table aria-label="Signet's turns this week, newest first">
        <TableHeader>
          <TableRow>
            <TableHead>Turn</TableHead>
            <TableHead hide="xl" numeric className="w-16">
              Steps
            </TableHead>
            <TableHead numeric className="w-20">
              Cost
            </TableHead>
            <TableHead className="w-28">Ended</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {trace.latest.map((t) => {
            const failed = t.tools.reduce((n, x) => n + x.failed, 0);
            return (
              <TableRow key={t.turn_id}>
                <TableRowHead className="max-w-0">
                  <span className="block truncate">
                    {t.person}
                    <span className="ml-1.5 text-meta text-muted-foreground tabular-nums">{monthDayTime(t.started_at)}</span>
                  </span>
                  <span className="block truncate text-meta text-muted-foreground">
                    {t.rfp ? (
                      <Link href={`/rfps/${t.rfp.rfp_id}`} className="rounded-xs outline-none hover:underline focus-visible:focus-ring">
                        {where(t)}
                      </Link>
                    ) : (
                      where(t)
                    )}
                  </span>
                  <span className="block text-meta text-muted-foreground">
                    {t.tools.length ? t.tools.map(toolWords).join(", ") : "No tools"}
                    {failed > 0 && <span className="font-semibold text-attention"> · {failed === 1 ? "1 call failed" : `${failed} calls failed`}</span>}
                  </span>
                  {t.question && <span className="block truncate text-meta text-tertiary italic">Shared: {t.question}</span>}
                </TableRowHead>
                <TableCell hide="xl" numeric>
                  {t.steps}
                </TableCell>
                <TableCell numeric>{usdFine(t.cost_usd)}</TableCell>
                <TableCell>
                  <span className={t.status === "failed" || t.status === "interrupted" ? "font-semibold text-attention" : t.status === "done" ? "text-muted-foreground" : undefined} title={t.note ?? undefined}>
                    {ENDED[t.status]}
                  </span>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {trace.turns > trace.latest.length && (
        <p className="text-meta text-muted-foreground">
          The latest {trace.latest.length} of {trace.turns} turns this week.
        </p>
      )}
    </>
  );
}
