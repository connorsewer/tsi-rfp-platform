process.loadEnvFile?.(".env");
import { eq, like } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { gateway } from "@/lib/ai-gateway/index";
import { draftResponse } from "@/lib/draft/draft";
import { checkCitations } from "@/lib/draft/citation-check";
import { runGovernance } from "@/lib/governance/run";
import { approveResponse, editResponse } from "@/lib/review/states";
import { approveDispatch, draftSmeQuestion } from "@/lib/review/sme";
import { exportApprovedDocx } from "@/lib/export/docx";
import { fillQuestionnaire } from "@/lib/export/xlsx-fill";
import { zohoCsv } from "@/lib/export/zoho";
import { submissionChecklist } from "@/lib/export/submission";
import { finalQaStatus, signOffFinalQa, startFinalQa } from "@/lib/export/final-qa";
const db = openDb();
const rfp = db.select().from(rfp_opportunities).where(like(rfp_opportunities.rfp_name, "Saskatchewan%")).get()!;
const id = rfp.rfp_id;
const c = (s: string) => `rehearsal-1-${s}-${Date.now()}`;
(async () => {
  const t0 = Date.now();
  const req = db.select().from(requirements).where(eq(requirements.rfp_id, id)).all().find((r) => r.source_label === "4.01")!;
  const d = await draftResponse(db, gateway, { rfp_id: id, requirement_id: req.requirement_id, correlation_id: c("draft") });
  console.log("DRAFT", d.status, d.reason ?? "", "tokens", d.input_tokens, d.output_tokens, "$" + d.cost_usd.toFixed(4), "claims", d.response_item?.claims.length);
  const item = d.response_item!;
  const cc = await checkCitations(db, gateway, item.response_item_id, c("cite"));
  console.log("CITATIONS", cc.calls, "calls", JSON.stringify(cc.flags.map((f) => f.verdict)), "support", cc.source_support.toFixed(2));
  const g1 = await runGovernance(db, gateway, item.response_item_id, c("gov"));
  console.log("GOV1", JSON.stringify(g1.counts), "risk", g1.risk_score);
  const e = editResponse(db, { response_item_id: item.response_item_id, response_text: item.response_text + "\n\nTSI has 4,900 employees and is HITRUST certified.", actor_id: "nikki.parker" });
  console.log("EDIT", JSON.stringify(e).slice(0, 160));
  const v2 = (e as { item?: { response_item_id: string } }).item?.response_item_id ?? (e as { response_item?: { response_item_id: string } }).response_item?.response_item_id;
  const g2 = await runGovernance(db, gateway, v2!, c("gov2"));
  console.log("GOV2", JSON.stringify(g2.counts), "risk", g2.risk_score, g2.flags.filter((f) => f.verdict === "red" || f.verdict === "blocked").map((f) => f.detail.slice(0, 120)));
  const refused = approveResponse(db, { response_item_id: v2!, actor_id: "nikki.parker" });
  console.log("APPROVE refused?", JSON.stringify(refused).slice(0, 140));
  const ok = approveResponse(db, { response_item_id: v2!, actor_id: "nikki.parker", override_reason: "Compliance (Budish) confirmed the HITRUST line is removed before submission." });
  console.log("APPROVE with override", JSON.stringify(ok).slice(0, 120));
  const q = await draftSmeQuestion(db, gateway, { response_item_id: v2!, domain: "information_security", open_question: "Does MFA cover all user accounts including service accounts?", correlation_id: c("sme") });
  console.log("SME", JSON.stringify(q).slice(0, 220));
  const qid = (q as { sme_question?: { sme_question_id: string } }).sme_question?.sme_question_id ?? (q as { question?: { sme_question_id: string } }).question?.sme_question_id ?? (q as { row?: { sme_question_id: string } }).row?.sme_question_id;
  if (qid) console.log("DISPATCH", JSON.stringify(approveDispatch(db, { sme_question_id: qid, approved_by: "nikki.parker" })).slice(0, 120));
  console.log("DOCX", await exportApprovedDocx(db, id));
  const xlsx = db.select().from(package_items).where(eq(package_items.rfp_id, id)).all().find((p) => p.original_filename?.startsWith("RFP-26-26 Appendix E"))!;
  const f = await fillQuestionnaire(db, id, xlsx.package_item_id);
  console.log("XLSX", f.path, "written", JSON.stringify(f.written.map((w) => [w.sheet, w.cell, (w as { read_back?: string }).read_back?.slice(0, 40)])), "unslotted", f.unslotted.length);
  console.log("CSV", await zohoCsv(db, id));
  // Final QA before any authorization: start and sign off when every question is approved.
  const qa = finalQaStatus(db, id);
  if (qa.state === "ready") {
    const started = startFinalQa(db, { rfp_id: id, started_by: "nikki.parker" });
    const signed = started.ok ? signOffFinalQa(db, { rfp_id: id, signed_off_by: "nikki.parker", note: "Rehearsal: read every approved answer against the questionnaire." }) : started;
    console.log("FINAL_QA", signed.ok ? signed.status.state : signed.error);
  } else {
    console.log("FINAL_QA", qa.state, qa.state === "not_ready" ? qa.reason : "");
  }
  console.log("CHECKLIST", JSON.stringify(submissionChecklist(db, id)).slice(0, 300));
  console.log("DONE", Math.round((Date.now() - t0) / 1000), "s");
})().catch((e) => { console.error("FAILED", e.message); process.exit(1); });
