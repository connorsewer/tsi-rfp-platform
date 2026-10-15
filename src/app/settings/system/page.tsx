import { monthDay } from "@/lib/format/date";
import { usd } from "@/lib/format/money";
import { CircleCheck, Gauge } from "lucide-react";
import Link from "next/link";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { monthDayTime, monthDayYear } from "@/lib/format/date";
import { label } from "@/components/rfp/labels";
import { rfpShortName } from "@/components/rfp/short-name";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { Meter } from "@/components/tsi/meter";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { Card } from "@/components/tsi/card";
import { SectionKeys } from "@/components/tsi/section-keys";
import { Advanced } from "@/components/tsi/advanced";
import { SettingsGroup } from "@/components/tsi/settings-group";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow, TableRowHead } from "@/components/ui/table";
import { policy } from "@/config/policy";
import { MODEL_CATALOG, defaultModelFor } from "@/lib/ai-gateway/settings";
import { systemReserve } from "@/lib/ai-gateway/spend";
import { judgeAdapter } from "@/lib/ai-gateway/judge";
import { getDb } from "@/lib/domain/db";
import { AI_PROVIDER, MODEL_TIER, type AiProvider, type ModelTier } from "@/lib/domain/enums";
import { JEV_FEATURE_LABEL } from "@/lib/settings/settings-view";
import { KEY_ENV_VAR, systemPage } from "@/lib/settings/system-page";
import { DemoDataForm, ModelForm } from "../settings-forms";
import { isDemoMode } from "@/lib/shell/demo";
import { EMBEDDING, embedder } from "@/lib/ai-gateway/embed";
import { maybeRefresh, meaningOn } from "@/lib/retrieve/embeddings";
import { ActButton } from "@/components/evals/check-accuracy-acts";
import { buttonVariants } from "@/components/ui/button";
import { measureAction, samplePairsAction } from "./labels/actions";
import { settingName } from "@/lib/policy/policy-view";
import { PortalWatchForm } from "./portals/portal-watch-form";
import { portalSources } from "@/lib/portals/watch";
import { EmailForm } from "./email-form";
import { BackupForm } from "./backup-form";
import { people } from "@/lib/domain/schema";
import { me, operatorWhoCan, seesOperatorEdits, seesSuperAdminEdits, superAdmin } from "@/lib/shell/me";
import { operatorEmails } from "@/lib/shell/operator";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { DISK_WARN_PCT } from "@/lib/shell/deep-health";
import { TraceTable, traceSummary } from "@/components/ask/trace-table";
import { askMode, askModeLine } from "@/lib/ask/flag";
import { wordDeskLine, wordDeskOn } from "@/lib/write/word-out";
import { askTrace } from "@/lib/ask/trace";
import { openFlagCount } from "@/lib/ask/turn-flags";
import { runningVersion, versionLine } from "@/lib/settings/version";
import { cspMode } from "@/lib/shell/csp";
import { cspReportCounts } from "@/lib/shell/csp-report";
import { Tip } from "@/components/tsi/tip";
import { cn } from "@/lib/utils";

const pct = (x: number) => `${Math.round(x * 100)}%`;
const gb = (mb: number) => (mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} GB` : `${mb.toLocaleString()} MB`);
const pctOr = (x: number | null) => (x === null ? "–" : pct(x));
const ASK_MODE = { off: "Off", reads: "Reads only", acts: "Makes changes" } as const;

export const metadata = { title: "System · Settings · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * Settings › System (D-112): how the app runs, for whoever keeps it running. Team is
 * the view Settings opens on.
 *
 * docs/ui/pages/settings.md (WO-UI-29), redrawn in the design audit: one frame, a group per
 * concern with its rule on the left and its controls on the right, spend as meters, and
 * only the exceptions called out (a ceiling from .env, a ceiling reached, no ceiling).
 */
const CSP_MODE = { enforce: "Enforced", report: "Reports only", off: "Off" } as const;

/** A platform group's one line for someone who isn't its operator. */
const keptBy = (who: string) => `Kept by ${who}`;
function KeptLine({ who, can = "see and change this" }: { who: string; can?: string }) {
  return <p className="text-table text-pretty text-muted-foreground">Only {who} can {can}.</p>;
}

export default async function SystemSettingsPage() {
  await showViewerTimes();
  const db = getDb();
  // D-083: opening Settings also starts the meaning index's refresh when entries are waiting.
  const refreshing = meaningOn() && maybeRefresh(db, embedder) !== null;
  const { tiers, view, meaning, problems, swept, facts, labels, measured, measuring, greenLine, cases, caseRows, watched, watching, email, mailState, backup, bucketSet, backingUp, keysPresent, disk } = await systemPage(db);
  const defaults = Object.fromEntries(AI_PROVIDER.map((p) => [p, Object.fromEntries(MODEL_TIER.map((t) => [t, defaultModelFor(p, t) ?? ""]))])) as Record<AiProvider, Record<ModelTier, string>>;
  const working = (process.env.AI_DEFAULT_PROVIDER as AiProvider | undefined) ?? tiers.reasoning.provider;
  const workingRow = view.spend.find((s) => s.provider === working);
  const ceilings = policy.spend.ceilings_usd;
  const demo = isDemoMode();
  const [viewer, isSuperAdmin, isOperator] = await Promise.all([me(), seesSuperAdminEdits(), seesOperatorEdits()]);
  // Once OPERATOR_EMAILS names the operator, the platform's own groups are theirs; everyone else sees who keeps them.
  const kept = operatorEmails() !== null && !isOperator ? operatorWhoCan() : null;
  // Ask's trace is a super admin's to read, so it asks what a super admin's change asks (signed out, the admin password).
  const trace = (await superAdmin()).ok ? await askTrace(db) : null;
  const flagged = trace ? openFlagCount(db) : 0;
  // What Ask may do here, named with the switch for the next thing.
  const ask = askMode();
  // What the page script policy blocked this week, per rule.
  const csp = { mode: cspMode(), reports: cspReportCounts(db) };
  const cspTotal = csp.reports.reduce((n, r) => n + r.count, 0);
  const mayEmail = isSuperAdmin || (email.owner?.person_id === viewer.personId && viewer.role !== "viewer");
  // Each group folds to one line with its state, and opens in place.
  // A super admin is warned while there is still room to add space.
  const volumeFull = isSuperAdmin && !!disk && disk.used_pct >= DISK_WARN_PCT;
  const summary = {
    models: MODEL_TIER.map((t) => `${t === "fast" ? "Fast" : "Reasoning"}: ${tiers[t].model_id}`).join(" · "),
    search: [
      !meaningOn() ? "Meaning off" : meaning.current >= meaning.entries ? `Meaning on ${meaning.entries.toLocaleString()} entries` : `Meaning ${meaning.current.toLocaleString()} of ${meaning.entries.toLocaleString()}`,
      problems.length === 0 ? "in step" : `${problems.length} ${problems.length === 1 ? "problem" : "problems"}`,
      swept ? `swept ${monthDay(swept.at)}` : null,
    ]
      .filter(Boolean)
      .join(" · "),
    accuracy: measuring
      ? "Measuring now"
      : [labels.total ? `${labels.labeled} of ${labels.total} labeled` : "No pairs sampled yet", measured ? `${pct(measured.score.agreement)} agree on ${monthDay(measured.at)}` : null, cases.left ? `${cases.left} Jev reads to label` : null].filter(Boolean).join(" · "),
    portals: !watching ? "Not started" : watched ? `Last read ${monthDay(watched.at)}, ${watched.added === 0 ? "nothing new" : `${watched.added} added`}` : "Not read yet",
    email: `${mailState === "on" ? "On" : mailState === "off" ? "Off" : "On, no relay yet"} · ${email.owner ? `${email.owner.name} owns it` : "no owner yet"}`,
    backups: volumeFull ? `Volume ${Math.round(disk!.used_pct)}% full` : !bucketSet ? "Off · no backup bucket in Railway yet" : !backingUp ? "Off on this copy" : backup.last ? `Last ${monthDay(backup.last.at)}${backup.check ? (backup.check.ok ? ` · tested ${monthDay(backup.check.at)}` : " · last test failed") : " · not tested yet"}` : "Not run yet",
    keys: keysPresent.length ? `${keysPresent.map((p) => label(p)).join(", ")} ${keysPresent.length === 1 ? "has a key" : "have keys"}` : "No keys",
    spend: [
      ...view.spend.filter((x) => x.spent_usd > 0 || x.reached).map((x) => `${label(x.provider)} ${usd(x.spent_usd)}${x.ceiling_usd > 0 ? ` of ${usd(x.ceiling_usd)}` : ""}${x.reached ? ", ceiling reached" : ""}`),
      `Jev ${view.jev.calls.toLocaleString()} of ${view.jev.limit.toLocaleString()} today`,
    ].join(" · "),
  };
  // A group that needs someone to act opens on its own.
  const needs = {
    accuracy: cases.left > 0,
    email: email.on && (!email.owner || !email.owner.email || mailState === "not_set_up"),
    backups: (bucketSet && backingUp && !!backup.check && !backup.check.ok) || volumeFull,
    spend: view.spend.some((s) => s.reached) || view.by_owner.some((o) => o.reached) || view.jev.calls >= view.jev.limit,
  };
  const roster = isSuperAdmin ? db.select({ id: people.person_id, name: people.name }).from(people).orderBy(people.name).all() : [];

  return (
    <PageFrame width="split">
      <SectionKeys acts={[]} />
      <PageHeader
        title="System"
        meta={
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{label(working)} is the working provider</span>
            {isSuperAdmin && <TextLink inline href="/settings/system/activity">Activity across every RFP</TextLink>}
            {workingRow && workingRow.ceiling_usd > 0 && (
              <>
                <Meter value={workingRow.spent_usd} max={workingRow.ceiling_usd} label={`${label(working)} spend against its ceiling`} valueText={`${usd(workingRow.spent_usd)} of ${usd(workingRow.ceiling_usd)}`} barClassName="w-16" />
              </>
            )}
          </span>
        }
      />

      {/* Every group here folds to one line, so they are rows in one card. */}
      <Card as="div">
        <SettingsGroup id="models" title="Models" summary={kept ? keptBy(kept) : summary.models} description="Which model runs each kind of work. A change applies to the next call.">
          {kept ? <KeptLine who={kept} /> : <ModelForm tiers={tiers} defaults={defaults} catalog={MODEL_CATALOG} />}
        </SettingsGroup>

        <SettingsGroup id="library-search" title="Library search" summary={summary.search} description="How drafting and Search and ask find library entries. Jev, the fact checker, then reads what they find.">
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

        <SettingsGroup id="check-accuracy" title="Check accuracy" summary={summary.accuracy} open={needs.accuracy} description="How often Jev agrees with a person, line by line. Label real pairs and sampled reads; a policy line moves only on these numbers.">
          <ul className="grid gap-x-8 @xl:grid-cols-2">
            <li className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
              <span>Labeled</span>
              <span className="text-muted-foreground tabular-nums">
                {labels.total ? `${labels.labeled} of ${labels.total}${labels.skipped ? ` · ${labels.skipped} skipped` : ""}` : "No pairs sampled yet"}
              </span>
            </li>
            <li className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
              <span>Measured</span>
              <span className="min-w-0 truncate text-muted-foreground tabular-nums" title={measured ? "Wrong greens: unsupported sentences the check shows green. Wrong reds: sound sentences it flags red." : undefined}>
                {measuring
                  ? "Measuring now"
                  : measured
                    ? `${monthDay(measured.at)} · ${pct(measured.score.agreement)} agree · ${pct(measured.score.false_green)} wrong greens · ${pct(measured.score.false_red)} wrong reds`
                    : "Not measured yet"}
              </span>
            </li>
            {greenLine?.at_current && (
              <li className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table @xl:col-span-2">
                <span>Green line</span>
                <span className="min-w-0 truncate text-muted-foreground tabular-nums">
                  {greenLine.current?.toFixed(2)} today: {pctOr(greenLine.at_current.wrong_act)} wrong greens
                  {!greenLine.at_target
                    ? " · no line keeps them at 2% on these labels"
                    : greenLine.at_target.line !== greenLine.current
                      ? ` · ${greenLine.at_target.line.toFixed(2)} would keep them at ${pctOr(greenLine.at_target.wrong_act)}`
                      : " · at or under the 2% target"}
                </span>
              </li>
            )}
          </ul>
          {caseRows.length > 0 && (
            <ul className="mt-3 flex flex-col">
              {caseRows.map((r) => (
                <li key={r.key} className="flex min-h-(--row-h) flex-wrap items-center justify-between gap-x-3 border-b border-border py-1 text-table">
                  {/* Measured here, set on Policy. */}
                  <Link href={`/policy#${r.line.path}`} className="rounded-xs underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
                    {settingName(r.line.path)}
                    {r.line.view ? ` (${r.line.view})` : ""}
                  </Link>
                  <span className="min-w-0 text-muted-foreground tabular-nums">
                    {r.reads ? `${r.reads} labelled` : `${r.open} to label`}
                    {r.at_current ? ` · ${r.current} today: ${pctOr(r.at_current.wrong_act)} wrong` : ""}
                    {r.reads ? (!r.at_target ? " · no line reaches 2% yet" : r.at_target.line !== r.current ? ` · ${r.at_target.line.toFixed(2)} for 2%` : " · at the 2% target") : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {cases.left > 0 && (
              <Link href="/settings/system/cases" className={buttonVariants({ size: "sm", variant: labels.left > 0 ? "secondary" : "default" })}>
                Label {cases.left} Jev {cases.left === 1 ? "read" : "reads"}
              </Link>
            )}
            {labels.left > 0 ? (
              <Link href="/settings/system/labels" className={buttonVariants({ size: "sm" })}>
                Label {labels.left} {labels.left === 1 ? "pair" : "pairs"}
              </Link>
            ) : (
              <ActButton act={samplePairsAction} primary={labels.total === 0}>
                {labels.total ? "Sample more pairs" : "Sample pairs from the drafts"}
              </ActButton>
            )}
            {labels.labeled > 0 && <ActButton act={measureAction}>Measure</ActButton>}
            {labels.labeled > 0 && (
              <a href="/settings/system/labels/csv" download className={cn(LINK_ALONE, "text-table")}>
                Download labels
              </a>
            )}
            {measured?.reads && (
              <a href="/settings/system/labels/reads" download className={cn(LINK_ALONE, "text-table")}>
                Download reads
              </a>
            )}
          </div>
          <Advanced>Reads are sampled as the app uses Jev, mostly ones near a line, up to 20 a line a day. Measure reads each labeled pair once with Jev, the check&rsquo;s own question; a pair read before reuses its read. The labels download is the sheet scripts/eval-judge.ts reads. Commit the reads download as evals/judge/reads.json and CI checks every change against the floors in evals/floors.json.</Advanced>
        </SettingsGroup>

        <SettingsGroup
          id="portals"
          title="Portal watch"
          summary={summary.portals}
          description={`Each morning, reads public buyer portals and adds notices that match a line of business to Intake, each with why it came in. A person decides every one. ${watching ? (process.env.PORTAL_WATCH === "off" ? "The morning run is off (PORTAL_WATCH)." : "Runs on its own each morning.") : "Starts once you read the portals and add what they found."}`}
        >
          <div className="flex flex-col gap-4">
            <ul className="grid gap-x-8 @xl:grid-cols-2">
              {portalSources().map((s) => {
                const last = watched?.sources.find((x) => x.id === s.id);
                const missing = s.missing();
                return (
                  <li key={s.id} className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
                    <a href={s.home} target="_blank" rel="noreferrer" className="rounded-xs outline-none hover:underline focus-visible:focus-ring">
                      {s.name}
                    </a>
                    <span className="min-w-0 truncate text-muted-foreground tabular-nums" title={last?.error ?? missing ?? undefined}>
                      {missing ?? (last?.error ? "Couldn\u2019t read last time" : last ? `${last.matched} matched of ${last.read.toLocaleString()}` : "Not read yet")}
                    </span>
                  </li>
                );
              })}
            </ul>
            {watched && (
              <p className="text-meta text-muted-foreground">
                Last read {monthDayYear(watched.at)}: {watched.added === 0 ? "nothing new" : `${watched.added} added to Intake`}.
              </p>
            )}
            <PortalWatchForm started={watching} />
          </div>
        </SettingsGroup>

        <SettingsGroup
          id="email"
          title="Email"
          summary={summary.email}
          open={needs.email}
          description={`Whether the app emails people the links it makes for them: expert questions, reviews, rechecks, and a reminder when one is overdue. ${email.owner ? `${email.owner.name} owns this` : "It has no owner yet"}; a super admin can change it too.`}
        >
          <ul className="grid gap-x-8 @xl:grid-cols-2">
            <li className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
              <span>Email to people</span>
              <span className={mailState === "on" ? "inline-flex items-center gap-1.5 text-foreground" : "text-muted-foreground"}>
                {mailState === "on" && <CircleCheck aria-hidden className="size-3.5" />}
                {mailState === "on" ? "On" : mailState === "off" ? "Off: links are shown to copy" : "On, but the server has no relay yet"}
              </span>
            </li>
            <li className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
              <span>Owner</span>
              <span className="text-muted-foreground">{email.owner ? `${email.owner.name}${email.owner.email ? "" : " (no email on People)"}` : "Nobody yet"}</span>
            </li>
          </ul>
          {mayEmail && <EmailForm on={email.on} ownerId={email.owner?.person_id ?? null} people={roster} canPickOwner={isSuperAdmin} />}
          <Advanced>
            Only people on People are emailed, at the address on their row; a buyer never is. Mail goes through the relay named by the Railway variables SMTP_URL and EMAIL_FROM (any SMTP service: a Microsoft 365 mailbox, SendGrid, Resend); links open at APP_URL, or the site&rsquo;s Railway address. EMAIL=off stops every send. Each email is recorded on Activity without its link. Microsoft Graph replaces the relay once Entra is set up.
          </Advanced>
        </SettingsGroup>

        <SettingsGroup
          id="backups"
          title="Backups"
          summary={summary.backups}
          open={needs.backups}
          description={`Each night after 3 a.m., a copy of the database and every file people added goes to a storage bucket off the volume. Two weeks of nights are kept, then one a week for two months. ${!bucketSet ? "Nothing is backed up until the bucket's variables are on the web service." : !backingUp ? "Backups are off on this copy (BACKUP=off, or a staging copy)." : "Runs on its own each night."}`}
        >
          <ul className="grid gap-x-8 @xl:grid-cols-2">
            <li className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
              <span>Last backup</span>
              <span className={backup.last ? "inline-flex items-center gap-1.5 text-foreground" : "text-muted-foreground"}>
                {backup.last && <CircleCheck aria-hidden className="size-3.5" />}
                {backup.last ? `${monthDayTime(backup.last.at)}, ${backup.last.kept} kept` : bucketSet ? "None yet" : "No bucket"}
              </span>
            </li>
            {isSuperAdmin && disk && (
              <li className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
                <span>Volume</span>
                <span className={volumeFull ? "font-semibold text-attention" : "text-muted-foreground"}>
                  {Math.round(disk.used_pct)}% of {gb(disk.total_mb)} used
                </span>
              </li>
            )}
            <li className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
              <span>Restore test</span>
              <Tip plain text={backup.check?.problem ?? undefined}><span className={backup.check && !backup.check.ok ? "font-semibold text-attention" : "text-muted-foreground"}>
                {!backup.check
                  ? "Not tested yet"
                  : backup.check.ok
                    ? `Opened ${monthDay(backup.check.at)}: ${backup.check.rfps.toLocaleString()} RFPs, ${backup.check.files.toLocaleString()} files`
                    : `Failed ${monthDay(backup.check.at)}`}
              </span></Tip>
            </li>
          </ul>
          {volumeFull && (
            <p className="text-table text-pretty font-semibold text-attention">
              The volume is {Math.round(disk!.used_pct)}% full. Add space to the volume in Railway before it fills, because uploads and backups fail on a full volume.
            </p>
          )}
          {kept ? backingUp && <KeptLine who={kept} can="back up now or test a restore" /> : isSuperAdmin && backingUp && <BackupForm hasBackup={Boolean(backup.last)} />}
          <Advanced>
            The bucket comes from Railway: add a bucket to the project, then on the web service add its credentials with either preset (BUCKET, ENDPOINT, ACCESS_KEY_ID, SECRET_ACCESS_KEY, REGION, or the AWS_ names) and BUCKET_URL_STYLE=path when its URLs are path style. The test downloads the newest backup, opens the database to the side and counts what it holds; the site is never touched. A real restore is scripts/restore-backup.ts, run from a Mac with railway ssh; docs/DEPLOY.md has the steps. BACKUP=off stops it; a staging copy never backs up unless BACKUP=on, so it can&rsquo;t write over the live backups.
          </Advanced>
        </SettingsGroup>

        <SettingsGroup id="keys" title="AI provider keys" summary={kept ? keptBy(kept) : summary.keys} description="Whether each provider has a key. Keys stay on the server and are never shown.">
          {kept ? <KeptLine who={kept} /> : <ul className="grid gap-x-8 @xl:grid-cols-2">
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
          </ul>}
        </SettingsGroup>

        <SettingsGroup
          id="spend"
          title="Spend"
          summary={summary.spend}
          open={needs.spend}
          description={
            <>
              The gateway refuses a call that would cross a ceiling. Each ceiling is a weekly allowance{view.window_start ? `, counted since ${monthDay(view.window_start)}` : ""}; it starts again on Monday. Work people start stops at {pct(1 - systemReserve())} of a ceiling and at each person&rsquo;s own allowance, so the app&rsquo;s own work keeps the rest. Ceilings, allowances and the Jev limit are set on{" "}
              <TextLink inline href="/policy#spend.ceilings_usd">
                Policy
              </TextLink>
              .
            </>
          }
          aside={ceilings.status === "pending_approval" ? <PendingApproval approver={ceilings.approver} href="/policy#spend.ceilings_usd" title={ceilings.note} /> : undefined}
        >
          <Table fixed aria-label="Spend against each provider's ceiling">
            <TableHeader>
              <TableRow>
                <TableHead>Provider</TableHead>
                <TableHead>Spent of ceiling</TableHead>
                <TableHead hide="xl" numeric>
                  Left
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {view.spend.map((s) => (
                <TableRow key={s.provider}>
                  <TableRowHead>
                    {label(s.provider)}
                    {s.ceiling_source === "env" && <span className="ml-1.5 text-meta text-muted-foreground">ceiling set on the server</span>}
                    {s.per_user && (
                      <span className="ml-1.5 text-meta text-muted-foreground">
                        {usd(s.per_user.usd)} a week a writer, {s.per_user.seats} {s.per_user.seats === 1 ? "writer" : "writers"}
                        {s.per_user.super_admin && `; ${usd(s.per_user.super_admin.usd)} a day a super admin for 7 days, ${s.per_user.super_admin.seats}`}
                      </span>
                    )}
                  </TableRowHead>
                  <TableCell>
                    {s.ceiling_usd > 0 ? (
                      <>
                        <Meter value={s.spent_usd} max={s.ceiling_usd} label={`${label(s.provider)} spend against its ceiling`} valueText={`${usd(s.spent_usd)} of ${usd(s.ceiling_usd)}`} className="flex-wrap gap-y-1" />
                        {s.people_usd > 0 && (
                          <p className="mt-1.5 text-meta text-muted-foreground">
                            Work people started: {usd(s.people_usd)} of {usd(s.people_limit_usd)}
                            {s.people_usd >= s.people_limit_usd ? ", so only the app’s own work runs now" : ""}.
                          </p>
                        )}
                      </>
                    ) : (
                      <span className="text-muted-foreground">
                        {usd(s.spent_usd)} · no ceiling, so calls are off
                      </span>
                    )}
                  </TableCell>
                  <TableCell hide="xl" numeric>
                    {s.reached ? (
                      <span className="inline-flex items-center gap-1.5 text-meta font-semibold text-attention">
                        <Gauge aria-hidden className="size-3.5" />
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
              <TableRow>
                <TableRowHead>
                  <Link href="/policy#spend.jev_daily_calls" className="rounded-xs underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
                    Jev checks
                  </Link>
                  <span className="ml-1.5 text-meta text-muted-foreground">last 24 hours</span>
                </TableRowHead>
                <TableCell>
                  <Meter value={view.jev.calls} max={view.jev.limit} label="Jev checks against the daily limit" valueText={`${view.jev.calls.toLocaleString()} of ${view.jev.limit.toLocaleString()} reads`} className="flex-wrap gap-y-1" />
                  <p className="mt-1.5 text-meta text-muted-foreground">
                    {view.jev.by_feature.length > 0 ? `Most: ${view.jev.by_feature.slice(0, 3).map((f) => `${JEV_FEATURE_LABEL[f.feature] ?? f.feature} ${f.calls.toLocaleString()}`).join(", ")}. ` : ""}
                    Library work stops at {view.jev.batch_limit.toLocaleString()}, so live RFPs keep the rest.
                  </p>
                  {judgeAdapter() !== "typesafe" && (
                    <p className="mt-1 text-meta font-semibold text-attention">
                      {judgeAdapter() === null ? "Jev has no key on this site, so checks read “not checked” until one is added." : "Jev has no key here, so checks come from a stand-in model and aren’t calibrated."}
                    </p>
                  )}
                </TableCell>
                <TableCell hide="xl" numeric>
                  {view.jev.calls >= view.jev.limit ? (
                    <span className="inline-flex items-center gap-1.5 text-meta font-semibold text-attention">
                      <Gauge aria-hidden className="size-3.5" />
                      Limit reached
                    </span>
                  ) : (
                    `${(view.jev.limit - view.jev.calls).toLocaleString()} reads`
                  )}
                </TableCell>
              </TableRow>
            </TableBody>
            <TableFooter className="bg-transparent">
              <TableRow>
                <TableRowHead>
                  Total, all time
                </TableRowHead>
                <TableCell className="font-semibold tabular-nums">{usd(view.total_usd)}</TableCell>
                <TableCell hide="xl" />
              </TableRow>
            </TableFooter>
          </Table>
          {view.spend.some((s) => s.reached) && (
            <p className="text-meta text-muted-foreground">A provider at its ceiling refuses new calls until its ceiling is raised.</p>
          )}

          <h3 className="mt-2 text-table font-semibold">This week by person</h3>
          <Table aria-label="This week's spend by person">
            <TableHeader>
              <TableRow>
                <TableHead>Person</TableHead>
                <TableHead>Spent of allowance</TableHead>
                <TableHead hide="xl" numeric>
                  Left
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {view.by_owner.map((o) => (
                <TableRow key={o.owner}>
                  <TableRowHead>
                    {o.name}
                    {o.kind === "agent" && <span className="ml-1.5 text-meta text-muted-foreground">agent, capped by the day</span>}
                    {o.role === "viewer" && <span className="ml-1.5 text-meta text-muted-foreground">viewer, reads with Ask</span>}
                    {o.period === "day" && o.kind === "person" && <span className="ml-1.5 text-meta text-muted-foreground">today, a day&rsquo;s allowance</span>}
                  </TableRowHead>
                  <TableCell>
                    {o.allowance_usd !== null && o.allowance_usd > 0 ? (
                      <Meter value={o.usd} max={o.allowance_usd} label={`${o.name}'s spend ${o.period === "day" ? "today" : "this week"} against their allowance`} valueText={`${usd(o.usd)} of ${usd(o.allowance_usd)}`} className="flex-wrap gap-y-1" />
                    ) : (
                      <span className={o.usd > 0 ? undefined : "text-muted-foreground"}>{usd(o.usd)}</span>
                    )}
                  </TableCell>
                  <TableCell hide="xl" numeric>
                    {o.reached ? (
                      <span className="inline-flex items-center gap-1.5 text-meta font-semibold text-attention">
                        <Gauge aria-hidden className="size-3.5" />
                        Allowance used
                      </span>
                    ) : o.allowance_usd === null ? (
                      <span className="text-muted-foreground">–</span>
                    ) : (
                      usd(Math.max(0, o.allowance_usd - o.usd))
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          <h3 className="mt-2 text-table font-semibold">
            By RFP {view.by_rfp.length > 0 && <span className="font-normal text-muted-foreground tabular-nums">{view.by_rfp.length}</span>}
          </h3>
          {view.by_rfp.length === 0 ? (
            <p className="text-table text-muted-foreground">No model spend yet.</p>
          ) : (
            <Table aria-label="Model spend by RFP">
              <TableHeader>
                <TableRow>
                  <TableHead>RFP</TableHead>
                  <TableHead numeric className="w-20">
                    Runs
                  </TableHead>
                  <TableHead numeric className="w-24">
                    Spent
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {view.by_rfp.map((r) => (
                  <TableRow key={r.rfp_id}>
                    <TableCell className="max-w-0">
                      <TextLink href={`/rfps/${r.rfp_id}/timeline?ai=1`} title={r.rfp_name} className="block truncate">
                        {rfpShortName(r)}
                      </TextLink>
                    </TableCell>
                    <TableCell numeric>{r.runs}</TableCell>
                    <TableCell numeric>{usd(r.total_usd)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </SettingsGroup>

        {trace && (
          <SettingsGroup
            id="ask"
            title="Ask"
            summary={[ASK_MODE[ask.mode], trace.turns ? traceSummary(trace) : null].filter(Boolean).join(" · ")}
            description={`${askModeLine(ask)} Below, each turn Ask ran this week: whose it was, where it was asked, the tools it called, what it cost and how it ended. Never what anyone asked or what Ask said, unless they shared the conversation or flagged an answer as wrong.`}
          >
            <TraceTable trace={trace} />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Link href="/settings/system/ask-flags" className={buttonVariants({ size: "sm", variant: flagged > 0 ? "default" : "secondary" })}>
                {flagged > 0 ? `Look at ${flagged} flagged ${flagged === 1 ? "answer" : "answers"}` : "Flagged answers"}
              </Link>
            </div>
          </SettingsGroup>
        )}

        <SettingsGroup id="word" title="Work in Word" summary={wordDeskOn() ? "On" : "Off"} description="Whether writers can take sections out to Word from the Document and bring the file back there.">
          <p className="text-table text-pretty text-muted-foreground">{wordDeskLine()}</p>
        </SettingsGroup>

        <SettingsGroup
          id="csp"
          title="Page script policy"
          summary={kept ? keptBy(kept) : `${CSP_MODE[csp.mode]} · ${cspTotal === 0 ? "no reports this week" : `${cspTotal.toLocaleString()} ${cspTotal === 1 ? "report" : "reports"} this week`}`}
          description="Which scripts a page may run (CSP). Browsers report anything it blocks, or would block when it only reports; each report keeps the rule, the kind of thing blocked and the page, never what the page held."
        >
          {kept ? (
            <KeptLine who={kept} />
          ) : csp.reports.length === 0 ? (
            <p className="text-table text-pretty text-muted-foreground">Nothing reported this week.</p>
          ) : (
            <ul className="grid gap-x-8 @xl:grid-cols-2">
              {csp.reports.map((r) => (
                <li key={r.directive} className="flex h-(--row-h) items-center justify-between gap-3 border-b border-border text-table">
                  <span>{r.directive}</span>
                  <span className="text-muted-foreground tabular-nums">
                    {r.count.toLocaleString()} since {monthDay(new Date(r.since).toISOString())}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Advanced>The CSP variable sets it: enforce blocks, off sends no policy, anything else reports only. Each report is also one line in the Railway log, for the page and what was blocked.</Advanced>
        </SettingsGroup>

        {demo && (
          <SettingsGroup id="demo-data" title="Demo data" summary="This workspace holds demo data; the numbers on Insights are not TSI's." description="Reads the three RFP packages from the source folder. Nothing outside this app is touched.">
            <DemoDataForm packages={["Saskatchewan", "Unity Health", "Denver Health"]} />
          </SettingsGroup>
        )}

        {/* The commit the site runs; the promote workflow's live-… release names it. The card's last row. */}
        <p className="border-t border-divider px-4 py-2.5 text-meta text-muted-foreground">{versionLine(runningVersion())}</p>
      </Card>
    </PageFrame>
  );
}
