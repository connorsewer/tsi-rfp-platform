import Link from "@/components/ui/link";
import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { buttonVariants } from "@/components/ui/button";
import { weekdayMonthDay } from "@/lib/format/date";
import type { LiteToday } from "@/lib/today/lite-today";
import { cn } from "@/lib/utils";

/**
 * Signet Lite Today: one card of the RFPs the person writes or owns, each with its one next step and one button, then
 * what is asked of them elsewhere (hidden when nothing is). The page keeps the normal sidebar and menu (Design MUST).
 * The first row the person's own step waits on gets the page's one primary button; every other button is outline.
 */
export function LiteTodayView({ name, today }: { name: string; today: LiteToday }) {
  const n = today.rows.length;
  const primary = today.rows.findIndex((r) => r.mine);
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-(--gutter) pt-8 pb-12">
      <header className="flex flex-col gap-1">
        <h1 className="text-title font-semibold text-balance">Hello, {name}.</h1>
        <p className="text-body text-muted-foreground">
          {today.role === "team"
            ? n === 0
              ? "No open RFP yet."
              : `${n} open ${n === 1 ? "RFP" : "RFPs"}.`
            : n === 0
              ? `No open RFP you ${today.role} yet.`
              : `${n} ${n === 1 ? "RFP" : "RFPs"} you ${today.role}.`}
        </p>
      </header>
      {n > 0 && (
        <Card title={today.role === "team" ? "Open RFPs" : "Your RFPs"} bodyClassName="p-0">
          <ul className="divide-y divide-border">
            {today.rows.map((r, i) => (
              <li key={r.rfp_id} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:gap-6">
                <div className="min-w-0 flex-1">
                  <p className="text-body font-semibold">{r.name}</p>
                  <p className="text-table text-muted-foreground">
                    {[r.due_at ? `Due ${weekdayMonthDay(r.due_at)}` : "No due date", r.left, r.stage, r.start > 0 ? `${r.start.toLocaleString()} on Start` : null].filter(Boolean).join(" · ")}
                  </p>
                  <p className="mt-1 text-body text-pretty">{r.step}</p>
                </div>
                <Link href={r.href} className={cn(buttonVariants({ variant: i === primary ? "default" : "outline" }), "min-h-11 shrink-0 sm:w-48 sm:justify-start")}>
                  {r.button}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {today.asked.length > 0 && (
        <Card title="Asked of you" bodyClassName="p-0">
          <ul className="divide-y divide-border">
            {today.asked.map((a) => (
              <li key={a.id} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:gap-6">
                <div className="min-w-0 flex-1">
                  <p className="text-body text-pretty">{a.title}</p>
                  {a.detail && <p className="text-table text-muted-foreground">{a.detail}</p>}
                </div>
                <Link href={a.href} className={cn(buttonVariants({ variant: "outline" }), "min-h-11 shrink-0 sm:w-48 sm:justify-start")}>
                  {a.button}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <p className="text-table text-muted-foreground">
        Every other RFP is on <TextLink inline href="/rfps">All RFPs</TextLink>. {today.needs > 1 ? `All ${today.needs.toLocaleString()} items waiting on you are on ` : "Every item waiting on you is on "}
        <TextLink inline href="/today?view=needs">the full list</TextLink>.
      </p>
    </div>
  );
}
