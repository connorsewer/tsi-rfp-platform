"use server";

import { revalidatePath } from "next/cache";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { label } from "@/components/rfp/labels";
import { gateway } from "@/lib/ai-gateway/index";
import { getDb } from "@/lib/domain/db";
import { classifyInBackground } from "@/lib/intake/auto-classify";
import { applyPortalWatch, planPortalWatch, portalSources, watchSummary, type SourceRead, type WatchPlan } from "@/lib/portals/watch";
import { acting, writer } from "@/lib/shell/me";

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

/** D-143. Only from the preview's button. Reads the portals again, adds what's new to Intake and starts the morning watch. */
export async function runPortalWatch(): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  try {
    const db = getDb();
    const plan = await planPortalWatch(db, portalSources());
    const ids = applyPortalWatch(db, plan, { id: await acting(), type: "user" });
    if (ids.length) classifyInBackground(db, gateway, ids);
    for (const path of ["/intake", "/today", "/settings/system"]) revalidatePath(path);
    return { ok: true, message: watchSummary(plan.sources, ids.length) };
  } catch (error) {
    return { ok: false, message: plainError(error, "The buyer portal") };
  }
}
