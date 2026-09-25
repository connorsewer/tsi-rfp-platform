/**
 * Next calls this once when the server starts. AI plan phase 2: close the runs the previous
 * process left open and pick the interrupted ones back up (src/lib/extract/recover.ts). Then
 * schedule the weekly library sweep (D-101) and start the agent routines tick (D-103).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [{ getDb }, { maybeSweep }] = await Promise.all([import("@/lib/domain/db"), import("@/lib/retrieve/sweep")]);
  scheduleSweep(() => maybeSweep(getDb()));
  if (process.env.RECOVER_JOBS !== "off") {
    const bootAt = new Date();
    const [{ gateway }, { recoverJobs }] = await Promise.all([import("@/lib/ai-gateway/index"), import("@/lib/extract/recover")]);
    try {
      const r = recoverJobs(getDb(), gateway, bootAt);
      if (r.closed) console.log(`[recover] closed ${r.closed} interrupted run(s), resumed ${r.resumed.length}`);
    } catch (err) {
      console.error("[recover]", err);
    }
  }
  // D-103: agent routines tick once a minute, and only while AGENT_ACCESS is on.
  if (process.env.AGENT_ROUTINES !== "off") (await import("@/lib/agent/ticker")).startAgentTicker(getDb);
}

/** D-101. The weekly library sweep: checked at boot and every six hours, run when a week has passed. */
function scheduleSweep(maybeSweep: () => Promise<import("@/lib/retrieve/sweep").SweepReport | null>) {
  if (process.env.LIBRARY_SWEEP === "off") return;
  const tick = async () => {
    try {
      const r = await maybeSweep();
      if (r) console.log(`[sweep] fixed ${r.fixed.word_index + r.fixed.vectors + r.fixed.fact_links}; ${r.facts.due} facts due, ${r.facts.proposed} proposed; ${r.edits?.proposals ?? 0} repeated edits`);
    } catch (err) {
      console.error("[sweep]", err);
    }
  };
  setTimeout(tick, 5_000).unref();
  setInterval(tick, 6 * 3_600_000).unref();
}
