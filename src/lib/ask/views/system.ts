import { policy } from "@/config/policy";
import { meaningOn } from "@/lib/retrieve/embeddings";
import { isDemoMode } from "@/lib/shell/demo";
import { systemPage } from "@/lib/settings/system-page";
import { askMode } from "../flag";
import { askTrace } from "../trace";
import { defineView } from "../view";

const rates = (r: { line: number; wrong_act: number | null; missed_act: number | null } | null) => (r ? { line: r.line, wrong_act: r.wrong_act, missed_act: r.missed_act } : null);

/**
 * Settings › System (audit C-05, D-112): the models each tier runs, AI spend against the
 * ceilings with each person's week (D-182) and each RFP's total, Jev's reads today, search's
 * index and health, how accurate the checks measure, the portal watch, email and backups, and
 * which providers have a key, what Ask may do here, and for a super admin, Ask's trace this week (tools, cost and how
 * each turn ended, never words unless the conversation was shared). Never a key, a bucket's address
 * or a backup's object key. Nothing on it comes from outside TSI. A view never starts work, so the
 * meaning index's refresh the page starts on opening isn't started here.
 */
export const systemView = defineView({
  route: "/settings/system",
  title: "System",
  roleShaped: true,
  read: async ({ db, principal }) => {
    const p = await systemPage(db);
    const trace = principal.role === "super_admin" ? await askTrace(db) : null;
    const working = process.env.AI_DEFAULT_PROVIDER ?? p.tiers.reasoning.provider;
    return {
      demo_copy: isDemoMode(),
      models: { fast: { provider: p.tiers.fast.provider, model: p.tiers.fast.model_id }, reasoning: { provider: p.tiers.reasoning.provider, model: p.tiers.reasoning.model_id }, working_provider: working },
      providers_with_a_key: p.keysPresent,
      spend: {
        since: p.view.window_start,
        total_usd: p.view.total_usd,
        ceiling_status: policy.spend.ceilings_usd.status,
        by_provider: p.view.spend.map((s) => ({ provider: s.provider, spent_usd: s.spent_usd, ceiling_usd: s.ceiling_usd, ceiling_from: s.ceiling_source, reached: s.reached, people_usd: s.people_usd, people_limit_usd: s.people_limit_usd })),
        // D-182: each person's week against their allowance, then agents and system work.
        this_week: p.view.by_owner.map((o) => ({ name: o.name, kind: o.kind, role: o.role, usd: o.usd, allowance_usd: o.allowance_usd, reached: o.reached })),
        by_rfp: p.view.by_rfp.map((r) => ({ rfp_id: r.rfp_id, rfp: r.rfp_name, issuer: r.issuer_name, total_usd: r.total_usd, runs: r.runs })),
      },
      jev: { reads_today: p.view.jev.calls, daily_limit: p.view.jev.limit, batch_limit: p.view.jev.batch_limit, usd: p.view.jev.usd, by_feature: p.view.jev.by_feature },
      search: {
        meaning: meaningOn() ? { entries: p.meaning.entries, indexed: p.meaning.current } : "off",
        problems: p.problems,
        last_swept: p.swept?.at ?? null,
        facts: { facts: p.facts.facts, due_for_a_check: p.facts.due, unowned: p.facts.unowned },
      },
      accuracy: {
        sentence_pairs: p.labels,
        measuring_now: p.measuring,
        measured: p.measured ? { at: p.measured.at, pairs: p.measured.score.pairs, agreement: p.measured.score.agreement, red_recall: p.measured.score.red_recall } : null,
        green_line: p.greenLine ? { current: p.greenLine.current, at_current: rates(p.greenLine.at_current), at_target: rates(p.greenLine.at_target) } : null,
        jev_reads_to_label: p.cases.left,
        jev_lines: p.caseRows.map((r) => ({ line: r.key, decides_whether_the_app: r.line.act, current: r.current, labelled: r.reads, waiting_for_a_label: r.open, at_current: rates(r.at_current), at_target: rates(r.at_target) })),
      },
      portal_watch: p.watching ? { last: p.watched ? { at: p.watched.at, added: p.watched.added, portals: p.watched.sources.map((s) => ({ portal: s.name, read: s.read, matched: s.matched, missing: s.missing })) } : null } : "not_started",
      email: { state: p.mailState, owner: p.email.owner?.name ?? null },
      // WO-ask step 2: whether Ask is off, reads, or makes changes here, and where a marked conversation's changes go.
      ask: askMode(),
      ask_trace: trace
        ? {
            since: trace.since,
            turns: trace.turns,
            by_status: trace.by_status,
            usd: trace.usd,
            latest: trace.latest.map((t) => ({ turn: t.turn_id, at: t.started_at, person: t.person, rfp_id: t.rfp?.rfp_id ?? null, rfp: t.rfp?.rfp_name ?? null, page: t.path, status: t.status, note: t.note, steps: t.steps, tools: t.tools, usd: t.cost_usd, question: t.question })),
          }
        : "super_admin_only",
      backups: !p.bucketSet ? "not_set_up" : !p.backingUp ? "off_on_this_copy" : { last: p.backup.last ? { at: p.backup.last.at, bytes: p.backup.last.bytes, kept: p.backup.last.kept } : null, tested: p.backup.check ? { at: p.backup.check.at, ok: p.backup.check.ok } : null },
    };
  },
});
