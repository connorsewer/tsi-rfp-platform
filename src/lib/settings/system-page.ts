import { getTiers } from "@/lib/ai-gateway/settings";
import { backupOn, backupState } from "@/lib/backup/backup";
import { dataDirOf, diskOf } from "@/lib/shell/deep-health";
import { bucketConfig } from "@/lib/backup/s3";
import type { Db } from "@/lib/domain/db";
import { AI_PROVIDER } from "@/lib/domain/enums";
import { emailSetting, emailState } from "@/lib/email/setting";
import { caseLines, caseProgress } from "@/lib/evals/jev-cases";
import { labelProgress, latestMeasureJob, latestMeasurement } from "@/lib/evals/label-store";
import { readsFromJudgeEval } from "@/lib/evals/policy-lines";
import { isJobLive } from "@/lib/extract/jobs";
import { stewardCounts } from "@/lib/facts/stewardship";
import { lastPortalWatch, portalWatchStarted } from "@/lib/portals/watch";
import { embeddingCoverage } from "@/lib/retrieve/embeddings";
import { healthProblems, libraryHealth } from "@/lib/retrieve/health";
import { lastSweep } from "@/lib/retrieve/sweep";
import { settingsView } from "./settings-view";

/** Presence only. A key's value never leaves the environment (AGENTS.md, Keys). */
export const KEY_ENV_VAR: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  azure: "AZURE_API_KEY",
  google: "GOOGLE_API_KEY",
};

/**
 * What Settings › System shows (D-112): the page renders it,
 * and Ask reads it through System's view. The models and spend, search's index and health, the
 * accuracy labels and measurements, the portal watch, email and backups, and which providers have
 * a key, never the key. Read-only: the page starts the meaning index's refresh itself (D-083).
 */
export async function systemPage(db: Db) {
  const [tiers, view] = await Promise.all([getTiers(db), settingsView(db)]);
  const meaning = embeddingCoverage(db);
  // The derived copies retrieval reads, checked against the entries.
  const problems = healthProblems(libraryHealth(db));
  const swept = lastSweep(db);
  const facts = stewardCounts(db);
  // D-116: labeled pairs and the latest measurement of the sentence check.
  const labels = labelProgress(db);
  const measured = latestMeasurement(db);
  const measuring = isJobLive(latestMeasureJob(db));
  const greenLine = measured?.lines.find((l) => l.line.view === "green");
  // Every other judged line, measured on sampled live reads a person labelled.
  const cases = caseProgress(db);
  const caseRows = caseLines(db, 0.02, measured?.reads ? readsFromJudgeEval(measured.reads) : []).filter((r) => r.reads > 0 || r.open > 0);
  // D-143: the portal watch, one row per portal.
  const watched = lastPortalWatch(db);
  const watching = portalWatchStarted(db);
  // D-142: email to people, owned by one person, and any super admin.
  const email = emailSetting(db);
  const mailState = emailState(db);
  const backup = backupState(db);
  const bucketSet = bucketConfig() !== null;
  const backingUp = backupOn();
  // How full the volume is: the one fact a person must act on before uploads and backups fail.
  const disk = diskOf(dataDirOf());
  const keysPresent = AI_PROVIDER.filter((p) => Boolean(process.env[KEY_ENV_VAR[p]]));
  return { tiers, view, meaning, problems, swept, facts, labels, measured, measuring, greenLine, cases, caseRows, watched, watching, email, mailState, backup, bucketSet, backingUp, keysPresent, disk };
}

export type SystemPage = Awaited<ReturnType<typeof systemPage>>;
