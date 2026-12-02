/**
 * `npx tsx scripts/open-work-baseline.ts [--json]` (on the live site, read-only:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/open-work-baseline.ts`)
 *
 * D-481 step 1. The time today's readers take to answer "ready to send?" and "what next?" for every open
 * RFP, so step 2's open-work read can be held to it (plan budget: open work for every open RFP adds no
 * more to Today than one RFP's read costs today). Opens DATABASE_PATH read-only: no migration, no writes.
 */
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { Db } from "@/lib/domain/db";
import { ROOT_ON_LIVE_DB, rootOnLiveDb } from "@/lib/domain/db";
import * as schema from "@/lib/domain/schema";
import { finalQaStatus, signOffRefusal } from "@/lib/export/final-qa";
import { submissionChecklist } from "@/lib/export/submission";
import { rfpFrame } from "@/lib/rfp/frame";
import { rfpOpenWork } from "@/lib/rfp/open-work-lines";
import { isClosed } from "@/lib/rfp/lifecycle";
import { openActs } from "@/lib/today/acts";
import { registerEmailKey } from "@/lib/people/email-sql";
import { peopleViewer, teamViewer } from "@/lib/today/viewer";

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
if (rootOnLiveDb(file, process.getuid?.())) {
  console.error(ROOT_ON_LIVE_DB);
  process.exit(1);
}
const sqlite = new Database(file, { readonly: true, fileMustExist: true });
const db = drizzle(registerEmailKey(sqlite), { schema }) as unknown as Db;

const rfps = db
  .select({ rfp_id: schema.rfp_opportunities.rfp_id, state: schema.rfp_opportunities.lifecycle_state, owner: schema.rfp_opportunities.opportunity_owner_id })
  .from(schema.rfp_opportunities)
  .all()
  .filter((r) => !isClosed(r.state));

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};
const RUNS = 5;
/** The median of RUNS timed calls, so one cold call on a small live set does not move the number. */
const ms = (f: () => unknown) =>
  median(
    Array.from({ length: RUNS }, () => {
      const t = performance.now();
      f();
      return performance.now() - t;
    }),
  );
const r1 = (n: number) => Math.round(n * 10) / 10;

// One warm-up pass of every read, so the first RFP does not carry the module and statement cache.
for (const { rfp_id } of rfps.slice(0, 1)) {
  submissionChecklist(db, rfp_id);
  finalQaStatus(db, rfp_id);
  signOffRefusal(db, rfp_id);
  rfpFrame(db, rfp_id);
  rfpOpenWork(db, rfp_id);
}

const perRfp = rfps.map(({ rfp_id }) => ({
  checklist: ms(() => submissionChecklist(db, rfp_id)),
  finalQa: ms(() => {
    finalQaStatus(db, rfp_id);
    signOffRefusal(db, rfp_id);
  }),
  frame: ms(() => rfpFrame(db, rfp_id)),
  // D-481 step 3: one RFP's open work as the pages will read it, to set the many-RFP read's budget.
  openWork: ms(() => rfpOpenWork(db, rfp_id)),
}));
// The deal owners of open RFPs stand in for viewers: Today is read the way they read it.
const owners = [...new Set(rfps.map((r) => r.owner).filter((o): o is string => !!o))].slice(0, 5);
const viewers = owners.length ? owners.map((id) => peopleViewer([id])) : [teamViewer()];
const today = viewers.map((v) => ms(() => openActs(db, v)));

const result = {
  database: file,
  open_rfps: rfps.length,
  per_rfp_median_ms: {
    send_checklist: r1(median(perRfp.map((r) => r.checklist))),
    final_qa: r1(median(perRfp.map((r) => r.finalQa))),
    frame: r1(median(perRfp.map((r) => r.frame))),
  },
  per_rfp_max_ms: r1(Math.max(0, ...perRfp.map((r) => r.checklist + r.finalQa + r.frame))),
  all_open_rfps_total_ms: r1(perRfp.reduce((s, r) => s + r.checklist + r.finalQa + r.frame, 0)),
  today_open_acts_median_ms: r1(median(today)),
  open_work: {
    per_rfp_median_ms: r1(median(perRfp.map((r) => r.openWork))),
    per_rfp_max_ms: r1(Math.max(0, ...perRfp.map((r) => r.openWork))),
    all_open_rfps_total_ms: r1(perRfp.reduce((s, r) => s + r.openWork, 0)),
  },
};

if (process.argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
else {
  console.log(`${result.open_rfps} open RFPs in ${file}`);
  console.log(`Per RFP, median: Send checklist ${result.per_rfp_median_ms.send_checklist} ms, Final QA ${result.per_rfp_median_ms.final_qa} ms, frame ${result.per_rfp_median_ms.frame} ms`);
  console.log(`Slowest RFP, the three together: ${result.per_rfp_max_ms} ms`);
  console.log(`All open RFPs, the three together: ${result.all_open_rfps_total_ms} ms`);
  console.log(`Today's open acts for one viewer, median of ${today.length}: ${result.today_open_acts_median_ms} ms`);
  console.log(`Open work, one RFP read one at a time: median ${result.open_work.per_rfp_median_ms} ms, slowest ${result.open_work.per_rfp_max_ms} ms, all open RFPs ${result.open_work.all_open_rfps_total_ms} ms`);
}
