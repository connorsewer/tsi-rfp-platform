/**
 * Next calls this once when the server starts. AI plan phase 2: close the runs the previous
 * process left open and pick the interrupted ones back up (src/lib/extract/recover.ts). Then
 * start the agent routines tick (D-102).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { getDb } = await import("@/lib/domain/db");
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
  // D-102: agent routines tick once a minute, and only while AGENT_ACCESS is on.
  if (process.env.AGENT_ROUTINES !== "off") (await import("@/lib/agent/ticker")).startAgentTicker(getDb);
}
