import { z } from "zod";
import { defineAction, type ActionContext, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { gateway as appGateway } from "@/lib/ai-gateway/index";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { classifyInBackground } from "@/lib/intake/auto-classify";
import { applyPortalWatch, planPortalWatch, portalSources, watchSummary } from "./watch";

/**
 * D-143, defined once (WO-ask, conversion slice D): read every buyer portal now and add what's new
 * to Intake, as the morning watch does, and start that watch. The page's button serves it from
 * `app/settings/system/portals/actions.ts`. New notices land for everyone, so it goes on a card;
 * the titles it shows are the portals', and Ask reads them labelled.
 */
type Preview = ActionPreview | ActionRefusal;
const nope = (message: string) => refuse("invalid_input", message);
const gatewayOf = (ctx: ActionContext) => ctx.gateway ?? appGateway;

export const PORTAL_ACTIONS = {
  portal_watch_run: defineAction({
    name: "portal_watch_run",
    title: "Check the buyer portals",
    describe: "Reads every buyer portal now and adds each new notice that fits TSI to Intake, as the morning watch does.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({}),
    refresh: () => ["/intake", "/today", "/settings/system"],
    preview: async (_i, { db }): Promise<Preview> => {
      try {
        const plan = await planPortalWatch(db, portalSources());
        if (!plan.add.length) return nope("The buyer portals have nothing new for Intake.");
        const n = plan.add.length;
        return {
          says: `Add ${n === 1 ? "1 notice" : `${n} notices`} from the buyer portals to Intake`,
          shows: plan.add.map((c) => ({ title: c.notice.title, buyer: c.notice.buyer, due: c.notice.due })),
          versions: { portal_watch: digest(plan.add.map((c) => `${c.notice.source}:${c.notice.notice_id}`)) },
          from: "portal_listing",
        };
      } catch (error) {
        return nope(plainError(error, "The buyer portal"));
      }
    },
    lasting: "Each notice becomes an intake item to decide, read on arrival and charged to whoever presses, and the morning watch carries on from here.",
    run: async (_i, ctx) => {
      const { db, principal } = ctx;
      try {
        const plan = await planPortalWatch(db, portalSources());
        const ids = applyPortalWatch(db, plan, { id: principal.actor_id, type: "user" });
        if (ids.length) classifyInBackground(db, gatewayOf(ctx), ids);
        return { ok: true, message: watchSummary(plan.sources, ids.length) };
      } catch (error) {
        return { ok: false, message: plainError(error, "The buyer portal") };
      }
    },
  }),
};
