import { PendingApprovalChip } from "@/components/rfp/chips";
import { PageHeader, Panel } from "@/components/rfp/page-header";
import { label } from "@/components/rfp/labels";
import { MODEL_CATALOG, defaultModelFor, getTiers } from "@/lib/ai-gateway/settings";
import { ceilingFor } from "@/lib/ai-gateway/spend";
import { getDb } from "@/lib/domain/db";
import { AI_PROVIDER, MODEL_TIER, type AiProvider, type ModelTier } from "@/lib/domain/enums";
import { costSummary, formatUsd } from "@/lib/shell/cost-summary";
import { DemoDataForm, ModelForm } from "./settings-forms";

export const metadata = { title: "Settings · TSI RFX platform" };
export const dynamic = "force-dynamic";

/** Presence only. A key's value never leaves the environment (AGENTS.md, Keys). */
const KEY_ENV_VAR: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  azure: "AZURE_API_KEY",
  google: "GOOGLE_API_KEY",
};

function Section({ id, title, lede, children }: { id: string; title: string; lede: string; children: React.ReactNode }) {
  return (
    <Panel className="mb-5 p-5">
      <h2 id={id} className="scroll-mt-20 text-base font-semibold">{title}</h2>
      <p className="mt-1 mb-4 max-w-2xl text-sm text-muted-foreground">{lede}</p>
      {children}
    </Panel>
  );
}

export default async function SettingsPage() {
  const db = getDb();
  const [tiers, spend] = await Promise.all([getTiers(db), costSummary(db)]);
  const defaults = Object.fromEntries(
    AI_PROVIDER.map((p) => [p, Object.fromEntries(MODEL_TIER.map((t) => [t, defaultModelFor(p, t) ?? ""]))]),
  ) as Record<AiProvider, Record<ModelTier, string>>;

  return (
    <>
      <PageHeader title="Settings" lede="Which provider and model each tier uses, which keys are present, and how much has been spent." />

      <Section id="models" title="Providers and models" lede="The fast tier handles extraction and classification. The reasoning tier handles drafting, triage synthesis, and verification.">
        <ModelForm tiers={tiers} defaults={defaults} catalog={MODEL_CATALOG} />
      </Section>

      <Section id="keys" title="Keys" lede="Presence only. Keys live in .env and are never shown, logged, or sent anywhere.">
        <ul className="grid gap-2 sm:grid-cols-2">
          {AI_PROVIDER.map((provider) => {
            const present = Boolean(process.env[KEY_ENV_VAR[provider]]);
            return (
              <li key={provider} className="flex items-center justify-between gap-3 rounded-sm border border-border px-3 py-2">
                <span className="font-semibold">{label(provider)}</span>
                <span
                  className={`inline-flex items-center rounded-sm border px-2 py-0.5 text-xs font-semibold ${
                    present ? "border-gov-green/35 bg-gov-green-tint text-gov-green" : "border-border bg-muted text-muted-foreground"
                  }`}
                >
                  {present ? "Key present" : "No key"}
                </span>
              </li>
            );
          })}
        </ul>
      </Section>

      <Section id="spend" title="Spend" lede="Ceilings come from .env, falling back to the policy value. The gateway refuses a call that would cross a ceiling.">
        <table className="w-full border-collapse text-[15px]">
          <caption className="sr-only">Spend ceiling and spend so far, per provider</caption>
          <thead>
            <tr className="border-b border-border text-left text-xs uppercase text-muted-foreground">
              <th scope="col" className="px-3 py-2 font-semibold">Provider</th>
              <th scope="col" className="px-3 py-2 font-semibold">Ceiling</th>
              <th scope="col" className="px-3 py-2 font-semibold">Spent</th>
              <th scope="col" className="px-3 py-2 font-semibold">Status</th>
            </tr>
          </thead>
          <tbody>
            {AI_PROVIDER.map((provider) => (
              <tr key={provider} className="border-b border-border last:border-0">
                <th scope="row" className="px-3 py-3 text-left font-semibold">{label(provider)}</th>
                <td className="px-3 py-3 tabular-nums">{formatUsd(ceilingFor(provider))}</td>
                <td className="px-3 py-3 tabular-nums">{formatUsd(spend.by_provider[provider] ?? 0)}</td>
                <td className="px-3 py-3"><PendingApprovalChip /></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-border">
              <th scope="row" className="px-3 py-3 text-left font-semibold">Total</th>
              <td className="px-3 py-3" />
              <td className="px-3 py-3 font-semibold tabular-nums">{formatUsd(spend.total_usd)}</td>
              <td className="px-3 py-3" />
            </tr>
          </tfoot>
        </table>
      </Section>

      <Section id="demo-data" title="Demo data" lede="Reads the three RFP packages from the source folder and writes package items and text chunks. Nothing outside this app is touched.">
        <DemoDataForm />
      </Section>
    </>
  );
}
