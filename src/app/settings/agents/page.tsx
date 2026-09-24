import { Bot } from "lucide-react";
import { headers } from "next/headers";
import { AgentRequestCard } from "@/components/agents/agent-request-card";
import { SettingsNav } from "@/components/shell/settings-nav";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { Advanced } from "@/components/tsi/advanced";
import { SettingsGroup } from "@/components/tsi/settings-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getDb } from "@/lib/domain/db";
import { agentAccessOn, keyState, listAgentKeys } from "@/lib/agent/keys";
import { openRequestViews } from "@/lib/agent/requests";
import { agentSpendToday } from "@/lib/agent/spend";
import { AGENT_PATH } from "@/lib/shell/site-gate";
import { TSI_ZONE } from "@/lib/time/zone";
import { CopyText, NewKeyForm, RevokeButton } from "./key-forms";

export const metadata = { title: "Agents · Settings · TSI RFX" };
export const dynamic = "force-dynamic";

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: TSI_ZONE }) : "Never");
const STATE_WORD = { active: "Live", expired: "Expired", revoked: "Revoked" } as const;

/**
 * D-079. Keys for agents that work the platform through MCP, and the requests they have filed.
 * The endpoint answers only while AGENT_ACCESS is "on" on the server.
 */
export default async function AgentsPage() {
  const db = getDb();
  const keys = listAgentKeys(db);
  const requests = openRequestViews(db);
  const on = agentAccessOn();
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const endpoint = `${proto}://${host}${AGENT_PATH}`;
  const live = keys.filter((k) => keyState(k) === "active").length;

  return (
    <PageFrame width="pane">
      <PageHeader
        title="Agents"
        nav={<SettingsNav />}
        meta={
          <>
            {on ? "Agent access is on" : "Agent access is off"} · {live} live {live === 1 ? "key" : "keys"}
            {requests.length > 0 && ` · ${requests.length} waiting on you`}
          </>
        }
      />

      <div>
        {requests.length > 0 && (
          <SettingsGroup id="asks" title="Your agents ask" description="Things only a person may do. Approving answers here approves each one as you.">
            <div className="flex flex-col gap-3">
              {requests.map((r) => (
                <AgentRequestCard key={r.request_id} r={r} />
              ))}
            </div>
          </SettingsGroup>
        )}

        <SettingsGroup
          id="connect"
          title="Connect an agent"
          description={
            on
              ? "Point any MCP client at this address with a key below."
              : "The address is closed. Whoever runs the server opens it, and can close it again at any moment."
          }
        >
          <div className="flex flex-col gap-3">
            <CopyText text={endpoint} />
            <p className="text-meta text-muted-foreground">Claude Code:</p>
            <CopyText code text={`claude mcp add --transport http rfx ${endpoint} --header "Authorization: Bearer <key>"`} />
            {!on && <Advanced>Set AGENT_ACCESS to on for the service in Railway. Any other value closes it.</Advanced>}
          </div>
        </SettingsGroup>

        <SettingsGroup id="new-key" title="New key" description="Each key acts for the RFP lead, within its lanes and daily cap, until it expires. Everything it changes is recorded under its name.">
          <NewKeyForm />
        </SettingsGroup>

        <SettingsGroup id="keys" title="Keys" description="Revoking works at once, even mid-task.">
          {keys.length === 0 ? (
            <EmptyState variant="inline" icon={<Bot aria-hidden />} title="No keys yet" body="Make one above for each agent you connect." />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>May</TableHead>
                    <TableHead className="text-right">Today</TableHead>
                    <TableHead>Expires</TableHead>
                    <TableHead>Last used</TableHead>
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {keys.map((k) => {
                    const state = keyState(k);
                    return (
                      <TableRow key={k.key_id} className={state === "active" ? undefined : "text-muted-foreground"}>
                        <TableCell>
                          <span className="font-medium whitespace-nowrap">{k.name}</span>
                          <span className="block font-mono text-meta text-muted-foreground">{k.key_hint}…</span>
                        </TableCell>
                        <TableCell>{k.lanes.join(", ")}</TableCell>
                        <TableCell className="text-right whitespace-nowrap tabular-nums">
                          ${agentSpendToday(db, k.name).toFixed(2)} of ${k.daily_cap_usd.toFixed(2)}
                        </TableCell>
                        <TableCell>{state === "active" ? day(k.expires_at) : STATE_WORD[state]}</TableCell>
                        <TableCell>{day(k.last_used_at)}</TableCell>
                        <TableCell className="text-right">{state === "active" && <RevokeButton keyId={k.key_id} name={k.name} />}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </SettingsGroup>
      </div>
    </PageFrame>
  );
}
