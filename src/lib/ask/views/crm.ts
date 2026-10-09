import { crmPage } from "@/lib/crm/crm-page";
import { outside } from "../untrusted";
import { defineView } from "../view";

/**
 * Settings › CRM (D-135, D-136, D-139): how many RFPs the CRM links, the last import's counts,
 * whether the connection is set up, whether the sync and write-back have started, the last
 * automatic sync, and whether writing is on. A failed sync's message can carry the CRM's own
 * error, so it comes back marked. The connection's keys and tokens never do.
 */
export const crmView = defineView({
  route: "/settings/crm",
  title: "CRM",
  read: ({ db }) => {
    const { linked, last, connected, started, writing, auto, sw, run } = crmPage(db);
    return {
      rfps_linked: linked,
      last_import: last ? { at: last.event_at, added: run?.created ?? null, updated: run?.updated ?? null, unchanged: run?.unchanged ?? null, skipped: run?.skipped ?? null, people_added: run?.people_added ?? null } : null,
      connected,
      sync: connected ? (started ? "every_five_minutes" : "not_started") : null,
      last_sync: auto ? { at: auto.at, ok: auto.ok, said: auto.ok ? auto.message : outside("crm_note", auto.message) } : null,
      // CRM_WRITE=off on the server wins over the page's switch.
      writing: sw.env_off ? "off_on_server" : !writing ? "not_started" : sw.off ? "off" : "on",
    };
  },
});
