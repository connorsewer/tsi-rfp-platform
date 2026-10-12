"use server";

import { plainError } from "@/lib/ai-gateway/plain-error";
import { label } from "@/components/rfp/labels";
import { getDb } from "@/lib/domain/db";
import { planPortalWatch, portalSources, type SourceRead, type WatchPlan } from "@/lib/portals/watch";
import { writer } from "@/lib/shell/me";
import { serverAction } from "@/lib/actions/server";

/** What the preview shows: each notice in a line, without its full text. */
export interface PortalPreview {
  sources: SourceRead[];
  skipped: WatchPlan["skipped"];
  add: Array<{ ref: string; title: string; buyer: string; source: string; line: string; due: string | null; why: string; url: string | null }>;
}

/** D-143. Reads every portal and says what the watch would add to Intake; writes nothing. */
export async function previewPortalWatch(): Promise<{ ok: true; preview: PortalPreview } | { ok: false; message: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  try {
    const plan = await planPortalWatch(getDb(), portalSources());
    return {
      ok: true,
      preview: {
        sources: plan.sources,
        skipped: plan.skipped,
        add: plan.add.map((c) => ({
          ref: `${c.notice.source}:${c.notice.notice_id}`,
          title: c.notice.title,
          buyer: c.notice.buyer,
          source: c.package.source_name,
          line: label(c.match.line_of_business),
          due: c.notice.due,
          why: c.package.why[0] ?? "",
          url: c.notice.url,
        })),
      },
    };
  } catch (error) {
    return { ok: false, message: plainError(error, "The buyer portal") };
  }
}

/** D-143. Only from the preview's button. Reads the portals again, adds what's new to Intake and starts the morning watch. Defined once in `lib/portals/portal-actions.ts`. */
export const runPortalWatch = serverAction("portal_watch_run", () => ({}));
