import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { finalQaStatus, signOffRefusal } from "@/lib/export/final-qa";
import { submissionChecklist } from "@/lib/export/submission";
import { eq } from "drizzle-orm";
import { portfolioRows } from "@/lib/rfp/portfolio";
import { rfpOpenWork } from "./open-work-lines";
import { rfpActs } from "@/lib/today/acts";
import { OPEN_WORK_PLACES } from "./open-work-places";
import { teamViewer } from "@/lib/today/viewer";

// D-481 recorded these as main had them, before D-528: the old way (FINAL_QA_START=press).
// The old way pinned: final QA by the press, and Send listing every check (D-528, D-529 off).
beforeEach(() => {
  vi.stubEnv("FINAL_QA_START", "press");
  vi.stubEnv("SEND_CHECKS", "all");
});
afterEach(() => vi.unstubAllEnvs());

/**
 * D-481 step 1, the proof. Ready to send is worked out in 7 places and the next step comes from 6
 * (plan https://claude.ai/artifact/NQ2nwB8oewgPCA3KKtZa6r). This file records, on main ad355442, where
 * they disagree, and maps every check Send and Final QA refuse on to the open-work kind that will
 * carry it. Steps 2 and 3 turn the "today" expectations below into "every reader says the same".
 */

const NIKKI = "nikki.parker";
const NOW = new Date("2026-11-20T00:00:00.000Z");

/** D-151: every portal check confirmed, so only the checks under test stand in the way. */
const ALL_CHECKS = {
  portal_name: "Testing portal",
  downloadable_files_checked: true,
  questionnaire_sections_checked: true,
  upload_sections_checked: true,
  q_and_a_checked: true,
  addenda_checked: true,
  submission_instructions_checked: true,
  non_downloadable_content_captured: true,
  hidden_tabs_or_sections_checked: true,
  character_limits_checked: true,
  package_complete: true,
  attested_by: NIKKI,
  attested_at: "2026-09-01T00:00:00.000Z",
};

/**
 * Every check Send's checklist can show, by the open-work kind that carries it (plan, "Appendix").
 * "advisory" rows stay beside the list and never stop the send. A new checklist row fails the
 * test below until it is placed here, so no row can skip open work.
 */
const CHECK_KIND = {
  questions_approved: "questions_not_done",
  answers_checked: "answers_not_checked",
  no_guess_blanks: "to_confirm",
  open_gates: "gates_not_decided",
  required_artifacts: "buyer_forms",
  pricing_form: "buyer_forms",
  signed_forms: "buyer_forms",
  compliance_matrix: "mandatory_open",
  printed_matrix: "mandatory_open",
  draft_checks: "portal_checks",
  review_checks: "portal_checks",
  addenda_read: "portal_checks",
  submit_checks: "portal_checks",
  final_qa: "final_qa_not_signed_off",
  no_blanks: "advisory",
  certification_claims: "advisory",
  form_pointers: "advisory",
  deadline_confirmed: "advisory",
  branded_proposal: "advisory",
  rfp_asks: "advisory",
  package_files: "advisory",
  authorization: "advisory",
  receipt: "advisory",
  client_logo: "advisory",
  letter_signed: "advisory",
} as const;

function seed() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "Proof", issuer_name: "Buyer", lifecycle_state: "final_qa", opportunity_owner_id: NIKKI, submission_deadline: "2026-12-01T20:00:00.000Z" })
    .returning()
    .get();
  db.insert(S.portal_checklists).values({ rfp_id: rfp.rfp_id, ...ALL_CHECKS }).run();
  const req = (v: Partial<typeof S.requirements.$inferInsert> & { source_label: string; ordinal: number }) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "r", normalized_requirement: v.source_label, category: "general", mandatory_level: "mandatory", ...v }).returning().get();
  const q = req({ source_label: "1.01", ordinal: 1 });
  // A mandatory instruction nobody has shown an answer place for: the D-030 refusal at sign-off.
  req({ source_label: "2.01", ordinal: 2, kind: "instruction" });
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "Yes.", status: "approved", owner_approved_by: NIKKI }).run();
  return { db, rfp_id: rfp.rfp_id };
}

describe("D-481 step 1: where ready to send and the next step disagree today", () => {
  it("D-030, step 3: Today, the Overview and the list say what is open beside the sign-off, and Today still offers it (checks are records, not gates)", () => {
    const { db, rfp_id } = seed();
    expect(finalQaStatus(db, rfp_id).state).toBe("in_qa");
    // The server never refuses the sign-off over the open row (D-545); the sign-off records it.
    expect(signOffRefusal(db, rfp_id)).toBeNull();

    // Open work names the open mandatory row as a line held before the sign-off.
    const { lines, next } = rfpOpenWork(db, rfp_id, { now: NOW });
    const mandatory = lines.find((l) => l.check === "compliance_matrix")!;
    expect(mandatory).toMatchObject({ words: "1 mandatory requirement still open: 2.01.", can: true });
    expect(mandatory.stops).toContain("sign_off");

    // Today (Connor, 18 Nov): the sign-off shows with the open lines as a warning; the line is in the RFP's one row for work nobody holds.
    const today = rfpActs(db, teamViewer(), rfp_id, NOW);
    expect(today.find((a) => a.kind === "sign_off_final_qa")!.evidenceSummary).toMatch(/Still open on /);
    const team = today.find((a) => a.id === `open_line:${rfp_id}:team`)!;
    expect(team.lines).toContain(mandatory.key);
    expect(team.evidenceSummary).toContain(mandatory.words);

    // The RFP list's row and the header's chip read the same lines: the same next step and the same count.
    const row = portfolioRows(db, NOW, []).find((r) => r.rfp_id === rfp_id)!;
    expect(row).toMatchObject({ next_action: next!.words, open_count: lines.length });

    // Once the row is closed, the line goes from Today and the sign-off stays.
    db.update(S.requirements).set({ mandatory_level: "requested" }).where(eq(S.requirements.source_label, "2.01")).run();
    const after = rfpActs(db, teamViewer(), rfp_id, NOW);
    expect(after.some((a) => a.kind === "sign_off_final_qa")).toBe(true);
    expect(after.flatMap((a) => a.lines ?? [])).not.toContain(mandatory.key);
  });

  it("the pricing and signed forms stop the send even when the buyer asked for neither", () => {
    // Today these two block on every RFP until a package item is marked as such. The plan's
    // "only when the buyer sent them" is a new rule: it ships with its own decision, not D-481.
    const { db, rfp_id } = seed();
    const rows = submissionChecklist(db, rfp_id, NOW);
    expect(db.select().from(S.package_items).all()).toEqual([]);
    expect(rows.filter((i) => i.key === "pricing_form" || i.key === "signed_forms").map((i) => [i.key, i.ok, i.blocking])).toEqual([
      ["pricing_form", false, true],
      ["signed_forms", false, true],
    ]);
  });

  it("every check Send can show is mapped to an open-work kind or kept as advisory", () => {
    const SRC = join(__dirname, "..", "export");
    // Each row literal: its key, and the `blocking:` written before the next row's key. The reminder
    // rows carry none: Send spreads them in with `blocking: false` (submission.ts, D-417).
    const rows = ["submission.ts", "reminders.ts"].flatMap((f) => {
      const text = readFileSync(join(SRC, f), "utf8");
      const found = [...text.matchAll(/key: "([a-z_]+)"/g)];
      return found.map((m, i) => ({ key: m[1], blocking: /blocking:\s*([^,\n}]+)/.exec(text.slice(m.index, found[i + 1]?.index))?.[1].trim() ?? (f === "reminders.ts" ? "false" : "unwritten") }));
    });
    const keys = new Set(rows.map((r) => r.key));
    expect([...keys].filter((k) => !(k in CHECK_KIND))).toEqual([]);
    // And no entry outlives its row.
    expect(Object.keys(CHECK_KIND).filter((k) => !keys.has(k))).toEqual([]);

    // A row that can block, written in the source or seen on the seed, is never mapped to advisory.
    const canBlock = rows.filter((r) => r.blocking !== "false").map((r) => r.key);
    expect(canBlock).toContain("printed_matrix");
    const { db, rfp_id } = seed();
    const seen = submissionChecklist(db, rfp_id, NOW)
      .filter((i) => i.blocking)
      .map((i) => i.key);
    const advisory = [...new Set([...canBlock, ...seen])].filter((k) => CHECK_KIND[k as keyof typeof CHECK_KIND] === "advisory");
    expect(advisory).toEqual([]);

    // S5: every row that can stop the send has one place on the Send page, and no place outlives its row.
    const stopKeys = Object.entries(CHECK_KIND).filter(([, kind]) => kind !== "advisory").map(([k]) => k);
    expect(stopKeys.filter((k) => !(k in OPEN_WORK_PLACES))).toEqual([]);
    expect(Object.keys(OPEN_WORK_PLACES).filter((k) => !stopKeys.includes(k))).toEqual([]);
  });
});

describe("D-481 step 4: Ask says what the page says", () => {
  it("the RFP, Overview, Checklist, Final QA and RFPs views read open work's lines, the lead and the offers the pages read", async () => {
    const { readView } = await import("@/lib/ask/views");
    const { VIEWS } = await import("@/lib/ask/views/index");
    const { finalQaOffers } = await import("@/lib/export/final-qa");
    const { submissionPage } = await import("@/lib/export/submission-page");
    const { readinessLead } = await import("./open-work-cards");
    const { linesByView, openLead } = await import("./open-work-lines");
    const { db, rfp_id } = seed();
    const nikki = { person_id: "p-nikki", actor_id: NIKKI, role: "writer", via: "ask", correlation_id: "ask.nikki.t1" } as const;
    const ids = new Set(["p-nikki", NIKKI]);
    const { lines, next } = rfpOpenWork(db, rfp_id, { viewer: ids });
    const lead = openLead(lines, next, ids);
    const read = async (path: string) => {
      const r = await readView(db, nikki, path, VIEWS);
      if (!r.ok) throw new Error(r.message);
      // A view's data is plain JSON; the test reads the fields it checks by name.
      return JSON.parse(JSON.stringify(r.data));
    };

    // The header's chip, its drawer and the stage bar.
    const rfp = await read(`/rfps/${rfp_id}`);
    expect(rfp.open_work.open).toBe(lines.length);
    expect(rfp.open_work.groups.flatMap((g: { lines: { line: string }[] }) => g.lines.map((l) => l.line))).toEqual(lines.map((l) => l.words));
    expect(rfp.open_work.by_stage).toEqual(linesByView(lines, true).stages);

    // The Overview's lead and card.
    const ov = await read(`/rfps/${rfp_id}/overview`);
    expect(ov.next_up.line).toBe(lead.line?.words);
    expect(ov.open_work.open).toBe(lines.length);

    // Checklist: each open row's detail as the page shows it.
    const page = submissionPage(db, rfp_id)!;
    const checklist = await read(`/rfps/${rfp_id}/submission`);
    for (const c of checklist.readiness.checks as { key: string; detail: unknown }[]) {
      const item = page.checklist.find((i) => i.key === c.key)!;
      const shown = readinessLead(item, item.detail, page.lineWords, false);
      expect(typeof c.detail === "string" ? c.detail : (c.detail as { text: string }).text).toBe(shown);
    }
    expect(JSON.stringify(checklist.readiness)).toContain(lines.find((l) => l.check === "compliance_matrix")!.words);

    // Every line keeps its press, and nothing in the block says a step cannot start (Code, D-545).
    for (const l of rfp.open_work.groups.flatMap((g: { lines: unknown[] }) => g.lines)) expect(l).toHaveProperty("opens");
    expect(JSON.stringify(rfp.open_work)).not.toMatch(/can_start|waits_on|cannot/);

    // Final QA: the page's offers, never a wait on a check (D-545).
    const qa = await read(`/rfps/${rfp_id}/review/final-qa`);
    const offers = finalQaOffers(db, rfp_id, finalQaStatus(db, rfp_id).state);
    expect({ start: !!qa.offers.start, sign_off: !!qa.offers.sign_off }).toEqual({ start: offers.start, sign_off: offers.record_sign_off });
    // The page's one press is a sign-off Ask also offers: `sign_off` never offers what the server refuses.
    if (offers.sign_off) expect(offers.record_sign_off).toBe(true);
    expect(qa.next).toBe("sign_off_final_qa");
    expect(qa.offers.sign_off.still_open).toContain(lines.find((l) => l.check === "compliance_matrix")!.words);

    // RFPs: the row's next step and its count.
    const list = await read("/rfps");
    expect(list.rfps.find((r: { rfp_id: string }) => r.rfp_id === rfp_id)).toMatchObject({ open: lines.length });
  });

  it("Ask's viewer is the page's: person id and actor id, so \"yours\" is the same in both (Code)", async () => {
    const { viewerIds } = await import("@/lib/ask/views/open-work");
    vi.stubEnv("SIGN_IN", "on");
    expect([...viewerIds({ person_id: "p-nikki", actor_id: NIKKI, role: "writer", via: "ask", correlation_id: "c" })].sort()).toEqual([NIKKI, "p-nikki"].sort());
  });

  it("on an RFP with a question not done, Ask offers the sign-off and lists what is still open (D-545)", async () => {
    const { readView } = await import("@/lib/ask/views");
    const { VIEWS } = await import("@/lib/ask/views/index");
    const { db, rfp_id } = seed();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "drafting" }).run();
    const q = db.insert(S.requirements).values({ rfp_id, requirement_text: "r", normalized_requirement: "1.02", source_label: "1.02", ordinal: 3, category: "general", mandatory_level: "mandatory" }).returning().get();
    expect(q).toBeTruthy();
    const r = await readView(db, { person_id: "p-nikki", actor_id: NIKKI, role: "writer", via: "ask", correlation_id: "c" }, `/rfps/${rfp_id}/review/final-qa`, VIEWS);
    if (!r.ok) throw new Error(r.message);
    const data = JSON.parse(JSON.stringify(r.data));
    expect(data.offers.sign_off).not.toBeNull();
    expect(data.offers.sign_off.still_open.join(" ")).toMatch(/question/);
  });
});

describe("D-481 step 5: one place works out ready to send, and only a person writes the next step", () => {
  const ROOT = join(__dirname, "..", "..");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
    });
  const source = files(ROOT).map((p) => ({ file: p.slice(ROOT.length + 1), text: readFileSync(p, "utf8") }));

  it("no file outside open work and the Send page works out ready to send from Send's rows or open work's stops", () => {
    const MODULE = new Set(["lib/rfp/open-work.ts", "lib/export/send-page.ts"]);
    const VERDICT = [/\.stops\.includes\("send"\)/, /\bstops\.length\s*(===|>|<|!==)\s*0/, /\bblocking\s*&&\s*!\s*\w+\.ok\b/, /\bblocksSubmission\b/];
    const found = source.filter((s) => !MODULE.has(s.file)).flatMap((s) => VERDICT.filter((re) => re.test(s.text)).map((re) => `${s.file}: ${re.source}`));
    expect(found).toEqual([]);
  });

  it("no file but next-step.ts writes an RFP's next step: stage steps leave it to a person (D-213)", () => {
    // A transition's patch cannot carry it (TransitionInput omits it, so tsc refuses); this catches a direct write.
    const WRITE = /(?:update|insert)\(\s*rfp_opportunities\s*\)[\s\S]{0,400}?\.(?:set|values)\(\s*\{[^;]*?\bnext_action(?:_due_at|_set)?\s*:/;
    const found = source.filter((s) => s.file !== "lib/rfp/next-step.ts" && WRITE.test(s.text)).map((s) => s.file);
    expect(found).toEqual([]);
  });
});
