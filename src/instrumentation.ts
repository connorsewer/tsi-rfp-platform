/**
 * Next calls this once when the server starts. AI plan phase 2: close the runs the previous
 * process left open and pick the interrupted ones back up (src/lib/extract/recover.ts).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.RECOVER_JOBS === "off") return;
  const bootAt = new Date();
  const [{ getDb }, { gateway }, { recoverJobs }] = await Promise.all([import("@/lib/domain/db"), import("@/lib/ai-gateway/index"), import("@/lib/extract/recover")]);
  try {
    const r = recoverJobs(getDb(), gateway, bootAt);
    if (r.closed) console.log(`[recover] closed ${r.closed} interrupted run(s), resumed ${r.resumed.length}`);
  } catch (err) {
    console.error("[recover]", err);
  }
}
