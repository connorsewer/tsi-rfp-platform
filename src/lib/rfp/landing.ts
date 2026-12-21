import { currentStage, lensFor, LITE_LANDING, locate, OVERVIEW_PATH, type StageFacts } from "@/lib/rfp/stages";
import type { RfpView } from "@/lib/domain/enums";
import { compareActs, isReminder, type Act } from "@/lib/today/acts";

/**
 * WO-UI-04: where `/rfps/[id]` lands, the page that redirects there and Ask's view
 * of it both read this. It lands on the stage the RFP is in (its lifecycle
 * state). When an act in that stage waits on you, that act decides where in the stage; an act left
 * over from an earlier stage stays on the "Waiting on you" line and never takes the landing. The
 * query string (`qs`, with its `?`) carries over, so `?assign=1` still opens Assign. Writer view:
 * a writer lands on the Document instead (lensFor), and their acts stay on the "Waiting on you"
 * line. `acts` is read only when the landing depends on them. D-193: anyone else, with no act in the
 * stage and no writer's lens, lands on the Overview, and so does everyone on a closed RFP (it has no
 * acts), since it reads as the record. D-516: a person who chose Lite lands on Start, whatever the stage.
 */
export async function rfpLanding(rfp_id: string, facts: StageFacts, role: string, acts: () => Act[] | Promise<Act[]>, qs = "", view: RfpView = "full"): Promise<string> {
  const root = `/rfps/${rfp_id}/`;
  if (view === "lite") return `${root}${LITE_LANDING}${qs}`;
  const lens = lensFor(role, facts);
  if (lens.landing) return `${root}${lens.landing.replace("#", `${qs}#`)}`;
  const stage = currentStage(facts);
  const act = (await acts())
    .filter((a) => a.rfpId === rfp_id && !a.running && a.group !== "waiting" && !isReminder(a) && a.href.startsWith(root) && a.href.length > root.length)
    .sort(compareActs)
    .find((a) => {
      const [path, search = ""] = a.href.slice(root.length).split("#")[0].split("?");
      return locate(path.split("/"), search, true).stage?.key === stage;
    });
  if (act) {
    const [path, hash = ""] = act.href.split("#");
    const [stagePath, actQuery] = path.split("?");
    // The act's own query (a filter, a question) wins; anything else the link carried rides along,
    // so a shared conversation's `?ask=` still opens Ask over the act's page (D-190).
    const query = new URLSearchParams(actQuery);
    const carried = new URLSearchParams(qs);
    for (const key of new Set(carried.keys())) if (!query.has(key)) for (const v of carried.getAll(key)) query.append(key, v);
    return `${stagePath}${query.size ? `?${query}` : ""}${hash ? `#${hash}` : ""}`;
  }
  return `${root}${OVERVIEW_PATH}${qs}`;
}
