import { agentAccessOn, keyState, listAgentKeys } from "@/lib/agent/keys";
import { PLAYBOOKS } from "@/lib/agent/playbooks";
import { openRequestViews } from "@/lib/agent/requests";
import { hookFor, routinesFor } from "@/lib/agent/routines";
import { agentSpendToday } from "@/lib/agent/spend";
import { AGENT_PATH } from "@/lib/shell/site-gate";
import { outside } from "../untrusted";
import { defineView } from "../view";

/**
 * Settings › Agents (D-079, D-103): whether agent access is on, what the connected agents ask a
 * person to do, the routines that wake each live key, and the keys with their lanes, spend today
 * and expiry. An agent's ask and its reasons are the agent's words, and come back marked. No key,
 * hint, hash, wake address or token ever comes back: a wake address is named by its host alone.
 */
export const agentsView = defineView({
  route: "/settings/agents",
  title: "Agents",
  read: ({ db }) => {
    const keys = listAgentKeys(db);
    return {
      agent_access: agentAccessOn() ? "on" : "off",
      // An MCP client points at this path on the site, with a key.
      address: AGENT_PATH,
      requests: openRequestViews(db).map((r) => ({
        id: r.request_id,
        agent: r.agent_name,
        kind: r.kind,
        kind_label: r.kind_label,
        rfp_id: r.rfp_id,
        rfp: r.rfp_name,
        ask: outside("agent_request", r.summary),
        why: outside("agent_request", r.rationale),
        objects: r.objects,
        at: r.created_at,
      })),
      routines: keys
        .filter((k) => keyState(k) === "active")
        .map((k) => {
          const h = hookFor(db, k.key_id);
          const on = new Map(routinesFor(db, k.key_id).map((r) => [r.playbook, r] as const));
          return {
            key: k.name,
            wake_address: h
              ? { host: new URL(h.url).host, format: h.format, last_woke: h.last_delivery_at, failures: h.failures, off: h.disabled_at ? (h.disabled_reason ?? "Turned off") : null }
              : null,
            playbooks: PLAYBOOKS.map((p) => {
              const r = on.get(p.playbook);
              return {
                playbook: p.playbook,
                title: p.title,
                when: p.when,
                on: !!r,
                ...(p.wake_on === "schedule" ? { at_time: r?.at_time ?? p.at_time ?? "07:30", days: r?.days ?? p.days ?? [] } : {}),
                missing_lanes: p.needs.filter((l) => !k.lanes.includes(l)),
                last_woke: r?.last_fired_at ?? null,
                next: r?.next_fire_at ?? null,
              };
            }),
          };
        }),
      keys: keys.map((k) => ({
        name: k.name,
        lanes: k.lanes,
        state: keyState(k),
        spent_today_usd: agentSpendToday(db, k.name),
        daily_cap_usd: k.daily_cap_usd,
        expires_at: k.expires_at,
        last_used_at: k.last_used_at,
      })),
    };
  },
});
