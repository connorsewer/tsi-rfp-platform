import { monthDay } from "@/lib/format/date";
import { usd } from "@/lib/format/money";
import { CircleCheck, OctagonX } from "lucide-react";
import Link from "next/link";
import { monthDayYear } from "@/lib/format/date";
import { label } from "@/components/rfp/labels";
import { rfpShortName } from "@/components/rfp/short-name";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { Meter } from "@/components/tsi/meter";
import { SettingsNav } from "@/components/shell/settings-nav";
import { PageFrame, PageHeader, SectionHeading } from "@/components/tsi/page-header";
import { SectionKeys } from "@/components/tsi/section-keys";
import { Advanced } from "@/components/tsi/advanced";
import { SettingsGroup } from "@/components/tsi/settings-group";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { policy } from "@/config/policy";
import { MODEL_CATALOG, defaultModelFor, getTiers } from "@/lib/ai-gateway/settings";
import { getDb } from "@/lib/domain/db";
import { AI_PROVIDER, MODEL_TIER, type AiProvider, type ModelTier } from "@/lib/domain/enums";
import { settingsView } from "@/lib/settings/settings-view";
import { DemoDataForm, DisplayForm, ModelForm } from "./settings-forms";
import { isDemoMode } from "@/lib/shell/demo";
import { EMBEDDING, embedder } from "@/lib/ai-gateway/embed";
import { embeddingCoverage, maybeRefresh, meaningOn } from "@/lib/retrieve/embeddings";
import { healthProblems, libraryHealth } from "@/lib/retrieve/health";
import { lastSweep } from "@/lib/retrieve/sweep";
import { stewardCounts } from "@/lib/facts/stewardship";

export const metadata = { title: "Settings · TSI RFX" };
export const dynamic = "force-dynamic";

/** Presence only. A key's value never leaves the environment (AGENTS.md, Keys). */
const KEY_ENV_VAR: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  azure: "AZURE_API_KEY",
  google: "GOOGLE_API_KEY",
};

/**
 * docs/ui/pages/settings.md (WO-UI-29), redrawn in the design audit: one frame, a group per
 * concern with its rule on the left and its controls on the right, spend as meters, and
 * only the exceptions called out (a ceiling from .env, a ceiling reached, no ceiling).
 */
export default async function SettingsPage() {
  const db = getDb();
  const [tiers, view] = await Promise.all([getTiers(db), settingsView(db)]);
  const defaults = Object.fromEntries(AI_PROVIDER.map((p) => [p, Object.fromEntries(MODEL_TIER.map((t) => [t, defaultModelFor(p, t) ?? ""]))])) as Record<AiProvider, Record<ModelTier, string>>;
  const working = (process.env.AI_DEFAULT_PROVIDER as AiProvider | undefined) ?? tiers.reasoning.provider;
  const workingRow = view.spend.find((s) => s.provider === working);
  const ceilings = policy.spend.ceilings_usd;
  const demo = isDemoMode();
  // D-083: opening Settings also starts the meaning index's refresh when entries are waiting.
  const refreshing = meaningOn() && maybeRefresh(db, embedder) !== null;
  const meaning = embeddingCoverage(db);
  // Audit R2: the derived copies retrieval reads, checked against the entries.
  const problems = healthProblems(libraryHealth(db));
  const swept = lastSweep(db);
  const facts = stewardCounts(db);

  return (
    <PageFrame width="split">
      <SectionKeys acts={[]} />
      <PageHeader
        title="Settings"
        nav={<SettingsNav />}
        meta={
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{label(working)} is the working provider</span>
            {workingRow && workingRow.ceiling_usd > 0 && (
              <>
                <Meter value={workingRow.spent_usd} max={workingRow.ceiling_usd} label={`${label(working)} spend against its ceiling`} valueText={`${usd(workingRow.spent_usd)} of ${usd(workingRow.ceiling_usd)}`} barClassName="w-16" />
              </>
            )}
          </span>
        }
      />

      <div className="flex flex-col">
        <SettingsGroup id="models" title="Models" description="Which model runs each kind of work. A change applies to the next call.">
          <ModelForm tiers={tiers} defaults={defaults} catalog={MODEL_CATALOG} />
        </SettingsGroup>

        <SettingsGroup id="library-search" title="Library search" description="How drafting and Search and ask find library entries. Jev, the fact checker, then reads what they find.">
          <ul className="grid gap-x-8 @xl:grid-cols-2">
            <li className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
              <span>Related words</span>
              <span className="text-muted-foreground">Fast model, once per question</span>
            </li>
            <li className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
              <span>Meaning</span>
              {!meaningOn() ? (
                <span className="text-muted-foreground">Off</span>
              ) : meaning.current >= meaning.entries ? (
                <span className="inline-flex items-center gap-1.5 text-foreground tabular-nums">
                  <CircleCheck aria-hidden className="size-3.5" />
                  {meaning.entries.toLocaleString()} entries
                </span>
              ) : (
                <span className="text-muted-foreground tabular-nums">
                  {refreshing ? "Building" : "Waiting"}: {meaning.current.toLocaleString()} of {meaning.entries.toLocaleString()}
                </span>
              )}
            </li>
            <li className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
              <span>Health</span>
              {problems.length === 0 ? (
                <span className="inline-flex items-center gap-1.5 text-foreground">
                  <CircleCheck aria-hidden className="size-3.5" />
                  In step
                </span>
              ) : (
                <span className="min-w-0 truncate text-muted-foreground tabular-nums" title={problems.join(" · ")}>
                  {problems.join(" · ")}
                </span>
              )}
            </li>
            <li className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
              <span>Weekly sweep</span>
              <span className="min-w-0 truncate text-muted-foreground tabular-nums" title="Puts the word index, vectors and fact links back in step, and counts the facts that need a person. Runs on its own once a week.">
                {swept ? `Last ran ${monthDayYear(swept.at)}` : "Not run yet"}
              </span>
            </li>
            <li className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
              <span>Facts</span>
              <Link href="/content/facts" className="min-w-0 truncate rounded-xs text-muted-foreground tabular-nums underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:focus-ring">
                {[`${facts.facts} in the registry`, facts.due && `${facts.due} due for a check`, facts.unowned && `${facts.unowned} with no owner`].filter(Boolean).join(" · ")}
              </Link>
            </li>
          </ul>
          <p className="mt-2 text-meta text-muted-foreground">An entry is read again after its text changes.</p>
          <Advanced>Meaning uses {EMBEDDING.model_id}.</Advanced>
        </SettingsGroup>

        <SettingsGroup id="keys" title="Keys" description="Whether each provider has a key. Keys stay on the server and are never shown.">
          <ul className="grid gap-x-8 @xl:grid-cols-2">
            {AI_PROVIDER.map((provider) => {
              const present = Boolean(process.env[KEY_ENV_VAR[provider]]);
              return (
                <li key={provider} className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
                  <span>{label(provider)}</span>
                  {present ? (
                    <span className="inline-flex items-center gap-1.5 text-foreground">
                      <CircleCheck aria-hidden className="size-3.5" />
                      Key present
                    </span>
                  ) : (
                    <span className="text-muted-foreground">No key</span>
                  )}
                </li>
              );
            })}
          </ul>
        </SettingsGroup>

        <SettingsGroup
          id="spend"
          title="Spend"
          description={<>The gateway refuses a call that would cross a ceiling.{view.window_start ? ` Counted since ${monthDay(view.window_start)}.` : ""}</>}
          aside={<PendingApproval approver={ceilings.approver} href="/policy#spend.ceilings_usd" title={ceilings.note} />}
        >
          <Table aria-label="Spend against each provider's ceiling">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Provider</TableHead>
                <TableHead scope="col">Spent of ceiling</TableHead>
                <TableHead scope="col" className="text-right">
                  Left
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {view.spend.map((s) => (
                <TableRow key={s.provider} className="hover:bg-transparent">
                  <TableHead scope="row" className="h-auto bg-transparent text-table font-normal text-foreground">
                    {label(s.provider)}
                    {s.ceiling_source === "env" && <span className="ml-1.5 text-meta text-muted-foreground">ceiling set on the server</span>}
                  </TableHead>
                  <TableCell>
                    {s.ceiling_usd > 0 ? (
                      <Meter value={s.spent_usd} max={s.ceiling_usd} label={`${label(s.provider)} spend against its ceiling`} valueText={`${usd(s.spent_usd)} of ${usd(s.ceiling_usd)}`} />
                    ) : (
                      <span className="text-muted-foreground">
                        {usd(s.spent_usd)} · no ceiling, so calls are off
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {s.reached ? (
                      <span className="inline-flex items-center gap-1.5 text-meta font-semibold text-attention">
                        <OctagonX aria-hidden className="size-3.5" />
                        Ceiling reached
                      </span>
                    ) : s.ceiling_usd === 0 ? (
                      <span className="text-muted-foreground">Off</span>
                    ) : (
                      usd(Math.max(0, s.ceiling_usd - s.spent_usd))
                    )}
                  </TableCell>
                </TableRow>
              ))}
              <TableRow className="hover:bg-transparent">
                <TableHead scope="row" className="h-auto bg-transparent text-table font-normal text-foreground">
                  Jev checks
                  <span className="ml-1.5 text-meta text-muted-foreground">last 24 hours</span>
                </TableHead>
                <TableCell>
                  <Meter value={view.jev.calls} max={view.jev.limit} label="Jev checks against the daily limit" valueText={`${view.jev.calls.toLocaleString()} of ${view.jev.limit.toLocaleString()} reads`} />
                </TableCell>
                <TableCell className="text-right">
                  {view.jev.calls >= view.jev.limit ? (
                    <span className="inline-flex items-center gap-1.5 text-meta font-semibold text-attention">
                      <OctagonX aria-hidden className="size-3.5" />
                      Limit reached
                    </span>
                  ) : (
                    `${(view.jev.limit - view.jev.calls).toLocaleString()} reads`
                  )}
                </TableCell>
              </TableRow>
            </TableBody>
            <TableFooter className="bg-transparent">
              <TableRow className="hover:bg-transparent">
                <TableHead scope="row" className="h-auto bg-transparent text-table font-normal text-foreground">
                  Total, all time
                </TableHead>
                <TableCell className="font-semibold">{usd(view.total_usd)}</TableCell>
                <TableCell />
              </TableRow>
            </TableFooter>
          </Table>
          {view.spend.some((s) => s.reached) && (
            <p className="text-meta text-muted-foreground">A provider at its ceiling refuses new calls until its ceiling is raised.</p>
          )}

          <SectionHeading as="h3" title="By RFP" meta={view.by_rfp.length > 0 ? view.by_rfp.length : undefined} className="mt-2" />
          {view.by_rfp.length === 0 ? (
            <p className="text-table text-muted-foreground">No model spend yet.</p>
          ) : (
            <Table aria-label="Model spend by RFP">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">RFP</TableHead>
                  <TableHead scope="col" className="w-20 text-right">
                    Runs
                  </TableHead>
                  <TableHead scope="col" className="w-24 text-right">
                    Spent
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {view.by_rfp.map((r) => (
                  <TableRow key={r.rfp_id}>
                    <TableCell className="max-w-0">
                      <Link href={`/rfps/${r.rfp_id}/timeline?ai=1`} title={r.rfp_name} className="block truncate rounded-xs text-link outline-none hover:underline focus-visible:focus-ring">
                        {rfpShortName(r)}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right">{r.runs}</TableCell>
                    <TableCell className="text-right">{usd(r.total_usd)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </SettingsGroup>

        {demo && (
          <SettingsGroup id="demo-data" title="Demo data" description="Reads the three RFP packages from the source folder. Nothing outside this app is touched.">
            <DemoDataForm packages={["Saskatchewan", "Unity Health", "Denver Health"]} />
          </SettingsGroup>
        )}

        <SettingsGroup id="display" title="Display" description="Yours only, kept in this browser.">
          <DisplayForm />
        </SettingsGroup>
      </div>
    </PageFrame>
  );
}
