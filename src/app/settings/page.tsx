import { OctagonX } from "lucide-react";
import Link from "next/link";
import { Quiet, Section } from "@/components/decide/section";
import { label } from "@/components/rfp/labels";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { SectionKeys } from "@/components/tsi/section-keys";
import { policy } from "@/config/policy";
import { MODEL_CATALOG, defaultModelFor, getTiers } from "@/lib/ai-gateway/settings";
import { getDb } from "@/lib/domain/db";
import { AI_PROVIDER, MODEL_TIER, type AiProvider, type ModelTier } from "@/lib/domain/enums";
import { settingsView } from "@/lib/settings/settings-view";
import { cn } from "@/lib/utils";
import { DemoDataForm, DisplayForm, ModelForm } from "./settings-forms";
import { isDemoMode } from "@/lib/shell/demo";

export const metadata = { title: "Settings · TSI RFX" };
export const dynamic = "force-dynamic";

/** Presence only. A key's value never leaves the environment (AGENTS.md, Keys). */
const KEY_ENV_VAR: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  azure: "AZURE_API_KEY",
  google: "GOOGLE_API_KEY",
};

const SECTIONS = [
  { id: "models", title: "Models" },
  { id: "keys", title: "Keys" },
  { id: "spend", title: "Spend" },
  { id: "demo-data", title: "Demo data" },
  { id: "display", title: "Display" },
] as const;

const TH = "border-b border-border py-1.5 pr-4 text-left text-xs font-normal whitespace-nowrap text-muted-foreground";
const TD = "border-b border-border py-1.5 pr-4 align-top";
const money = (n: number) => `$${n.toFixed(2)}`;

/**
 * docs/ui/pages/settings.md (WO-UI-29). Models per tier, key presence, spend against the
 * ceilings (moved here from the top bar), demo data and display preferences. One column.
 */
export default async function SettingsPage() {
  const db = getDb();
  const [tiers, view] = await Promise.all([getTiers(db), settingsView(db)]);
  const defaults = Object.fromEntries(AI_PROVIDER.map((p) => [p, Object.fromEntries(MODEL_TIER.map((t) => [t, defaultModelFor(p, t) ?? ""]))])) as Record<AiProvider, Record<ModelTier, string>>;
  const working = (process.env.AI_DEFAULT_PROVIDER as AiProvider | undefined) ?? tiers.reasoning.provider;
  const workingRow = view.spend.find((s) => s.provider === working);
  const ceilings = policy.spend.ceilings_usd;
  const demo = isDemoMode();
  const sections = SECTIONS.filter((s) => demo || s.id !== "demo-data");
  const n = (id: string) => sections.findIndex((s) => s.id === id) + 1;

  return (
    <div className="@container flex max-w-[76ch] flex-col gap-3">
      <SectionKeys acts={[]} />
      <div>
        <h1 className="text-lg font-semibold">Settings</h1>
        <p className="text-[13px] text-muted-foreground">
          {label(working)} working provider{workingRow && ` · ${money(workingRow.spent_usd)} of ${money(workingRow.ceiling_usd)} spent`}
        </p>
      </div>
      <nav aria-label="Settings sections" className="flex flex-wrap gap-1 border-b border-border pb-2">
        {sections.map((s) => (
          <a key={s.id} href={`#${s.id}`} className="rounded-sm px-2 py-1 text-[13px] text-muted-foreground outline-offset-1 hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus">
            {s.title}
          </a>
        ))}
      </nav>

      <div className="rounded-md border border-border bg-surface px-3">
        <Section n={n("models")} id="models" title="Models">
          <ModelForm tiers={tiers} defaults={defaults} catalog={MODEL_CATALOG} />
        </Section>

        <Section n={n("keys")} id="keys" title="Keys">
          <Quiet>Presence only. Keys live in .env and never show, log or send.</Quiet>
          <ul className="grid gap-x-6 gap-y-1 text-[13px] @md:grid-cols-2">
            {AI_PROVIDER.map((provider) => {
              const present = Boolean(process.env[KEY_ENV_VAR[provider]]);
              return (
                <li key={provider} className="flex items-center justify-between gap-3 border-b border-border py-1.5">
                  <span>{label(provider)}</span>
                  <span className={cn("text-xs", present ? "text-foreground" : "text-muted-foreground")}>{present ? "Key present" : "No key"}</span>
                </li>
              );
            })}
          </ul>
        </Section>

        <Section n={n("spend")} id="spend" title="Spend" aside={<PendingApproval approver={ceilings.approver} href="/policy#spend.ceilings_usd" title={ceilings.note} />}>
          <Quiet>
            The gateway refuses a call that would cross a ceiling.
            {view.window_start ? ` Counted since ${new Date(view.window_start).toLocaleDateString("en-US", { month: "short", day: "numeric" })}.` : ""}
          </Quiet>
          <table className="w-full border-separate border-spacing-0 text-[13px]" aria-label="Spend ceiling and spend so far, per provider">
            <thead>
              <tr>
                <th scope="col" className={TH}>
                  Provider
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  Ceiling
                </th>
                <th scope="col" className={cn(TH, "text-right")}>
                  Spent
                </th>
                <th scope="col" className={cn(TH, "pr-0")}>
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {view.spend.map((s) => (
                <tr key={s.provider}>
                  <th scope="row" className={cn(TD, "text-left font-normal")}>
                    {label(s.provider)}
                  </th>
                  <td className={cn(TD, "text-right whitespace-nowrap tabular-nums")}>
                    {money(s.ceiling_usd)} <span className="text-xs text-muted-foreground">{s.ceiling_source === "env" ? "(.env)" : "Policy default"}</span>
                  </td>
                  <td className={cn(TD, "text-right tabular-nums")}>{money(s.spent_usd)}</td>
                  <td className={cn(TD, "pr-0")}>
                    {s.reached ? (
                      <span className="inline-flex items-center gap-1.5 rounded-sm bg-gov-blocked px-1.5 py-0.5 text-xs font-semibold text-on-gov-blocked">
                        <OctagonX aria-hidden className="size-3.5" />
                        Ceiling reached. The gateway refuses new calls to {label(s.provider)}.
                      </span>
                    ) : s.ceiling_usd === 0 ? (
                      <span className="text-xs text-muted-foreground">Off: no ceiling set</span>
                    ) : (
                      <span className="text-xs text-muted-foreground">{money(Math.max(0, s.ceiling_usd - s.spent_usd))} left</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" className="py-1.5 pr-4 text-left font-medium">
                  Total, all time
                </th>
                <td />
                <td className="py-1.5 pr-4 text-right font-medium tabular-nums">{money(view.total_usd)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
          <h3 className="mt-2 text-xs text-muted-foreground">By RFP</h3>
          {view.by_rfp.length === 0 ? (
            <Quiet>No model spend yet.</Quiet>
          ) : (
            <table className="w-full border-separate border-spacing-0 text-[13px]" aria-label="Model spend by RFP">
              <thead>
                <tr>
                  <th scope="col" className={TH}>
                    RFP
                  </th>
                  <th scope="col" className={cn(TH, "text-right")}>
                    Runs
                  </th>
                  <th scope="col" className={cn(TH, "pr-0 text-right")}>
                    Spent
                  </th>
                </tr>
              </thead>
              <tbody>
                {view.by_rfp.map((r) => (
                  <tr key={r.rfp_id}>
                    <th scope="row" className={cn(TD, "max-w-0 text-left font-normal")}>
                      <Link href={`/rfps/${r.rfp_id}/timeline?ai=1`} className="block truncate text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
                        {r.rfp_name}
                      </Link>
                    </th>
                    <td className={cn(TD, "w-20 text-right tabular-nums")}>{r.runs}</td>
                    <td className={cn(TD, "w-24 pr-0 text-right tabular-nums")}>{money(r.total_usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>

        {demo && (
          <Section n={n("demo-data")} id="demo-data" title="Demo data">
            <Quiet>Reads the three RFP packages from the source folder and writes package items and text chunks. Nothing outside this app is touched.</Quiet>
            <DemoDataForm packages={["Saskatchewan", "Unity Health", "Denver Health"]} />
          </Section>
        )}

        <Section n={n("display")} id="display" title="Display">
          <Quiet>Yours only, kept in this browser.</Quiet>
          <DisplayForm />
        </Section>
      </div>
    </div>
  );
}
