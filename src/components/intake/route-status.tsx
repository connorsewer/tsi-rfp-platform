"use client";

import { formatDateTime } from "@/components/rfp/dates";
import { useZone } from "@/components/shell/zone";
import type { RouteStatus } from "@/lib/intake/route-link";
import type { RouteShare } from "@/app/intake/actions";
import { firstName } from "@/lib/text/first-name";
import { RouteAgain } from "./route-share";

const SAYS = { pursue: "says pursue", pass: "says pass", not_mine: "says it is not theirs" } as const;

/**
 * D-176. Where a routed item stands with the person it went to, in one or two lines, and the way
 * to send them a fresh link. Shown above the decision on Today and on the Intake item.
 */
export function RouteStatusLine({ route, routeAgain }: { route: RouteStatus; routeAgain?: (id: string) => Promise<{ ok: boolean; error?: string; share?: RouteShare }> }) {
  const zone = useZone();
  const first = firstName(route.person);
  const at = (iso: string) => formatDateTime(iso, zone);
  const link = route.link;
  let line: string;
  if (route.answer) line = `${first} ${SAYS[route.answer.value]} (${at(route.answer.at)}).`;
  else if (!link) line = `Routed to ${route.person}${route.routed_at ? ` ${at(route.routed_at)}` : ""}. No link was made for them yet.`;
  else if (link.state === "open") line = `Routed to ${route.person}. ${link.emailed ? "Emailed" : "Link made"} ${at(link.created_at)}; no answer yet.`;
  else if (link.state === "expired") line = `Routed to ${route.person}. The link expired with no answer.`;
  else line = `Routed to ${route.person}. The last link was withdrawn.`;
  const again = !route.answer && (!link || link.state !== "open") ? "Make a link and note" : "New link and note";
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-subtle p-3">
      <p className="text-table text-pretty">{line}</p>
      {route.answer?.note && <blockquote className="border-l-2 border-border-strong pl-3 text-table text-pretty whitespace-pre-line">{route.answer.note}</blockquote>}
      {routeAgain && !route.answer && <RouteAgain intake_event_id={route.intake_event_id} label={again} action={routeAgain} />}
    </div>
  );
}
