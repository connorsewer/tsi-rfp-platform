import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import { exhibit_ties, requirements, response_items, rfp_exhibits, rfp_opportunities } from "@/lib/domain/schema";
import { setDestination } from "@/lib/extract/destinations";
import { finalQaStatus } from "@/lib/export/final-qa";
import { submissionChecklist } from "@/lib/export/submission";
import { leadershipInsights } from "@/lib/insights/leadership";
import { rfpAssignments } from "@/lib/rfp/assignments";
import { rfpFrame } from "@/lib/rfp/frame";
import { rfpOverview } from "@/lib/rfp/overview";
import { rfpActs } from "@/lib/today/acts";
import { filterOf } from "@/lib/write/answer-filters";
import { answerRows } from "@/lib/write/answers";
import { doneByOwner, doneCounts, questionStates } from "./question-done";
import { teamViewer } from "@/lib/today/viewer";

/**
 * D-480. One RFP, three finished questions, each done by a different rule: a written answer a person
 * approved, a File upload with an exhibit in its slot (D-222), and a buyer-form question with its form
 * tied (D-426). On main 5c8e8437 Send said 3, the stage bar and the Overview tile 2, and the owner
 * counts, the Overview chart and Leadership 1. Every reader now says 3.
 */

const NIKKI: Principal = { person_id: "nikki.parker", actor_id: "nikki.parker", role: "super_admin", via: "button", correlation_id: "c-1" };
const NEIL = "p-neil";
const NOW = new Date("2026-11-11T15:00:00.000Z");

function seed() {
  const db: Db = openDb(":memory:");
  const rfp_id = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Proof", issuer_name: "Buyer", lifecycle_state: "drafting", submission_deadline: "2026-11-30T22:00:00.000Z", opportunity_owner_id: "nikki.parker" })
    .returning()
    .get().rfp_id;
  let n = 0;
  const row = (v: Partial<typeof requirements.$inferInsert>) =>
    db.insert(requirements).values({ rfp_id, ordinal: n++, category: "general", kind: "question", requirement_text: "q", normalized_requirement: "q", ...v }).returning().get();
  const written = row({ proposed_domain_owner_id: NEIL });
  const upload = row({ response_type: "file_upload", proposed_domain_owner_id: NEIL });
  // Nobody owns the form question, so the owner rows must still add up to the RFP's count.
  const form = row({});
  const answer = (requirement_id: string, version: number, status: (typeof response_items.$inferInsert)["status"], at = "2026-11-10T20:00:00.000Z") =>
    db.insert(response_items).values({ rfp_id, requirement_id, version, status, response_text: "A.", created_at: at, owner_approved_at: status === "approved" ? at : null }).run();
  answer(written.requirement_id, 1, "approved");
  setDestination(db, NIKKI, { rfp_id, requirement_id: form.requirement_id, destination: "buyer_form" });
  const tie = (requirement_id: string) => {
    const e = db.insert(rfp_exhibits).values({ rfp_id, version_id: `v-${requirement_id}`, added_by: "t" }).returning().get();
    db.insert(exhibit_ties).values({ rfp_id, exhibit_id: e.exhibit_id, requirement_id, tied_by: "t", tied_at: "2026-11-10T21:00:00.000Z" }).run();
  };
  tie(upload.requirement_id);
  tie(form.requirement_id);
  return { db, rfp_id, written, upload, form, answer };
}

/** What every reader says about how many questions are done. */
function readers(db: Db, rfp_id: string) {
  const qa = finalQaStatus(db, rfp_id);
  const checklist = submissionChecklist(db, rfp_id, NOW).find((i) => i.key === "questions_approved")!;
  const frame = rfpFrame(db, rfp_id)!;
  const owners = rfpAssignments(db, rfp_id, NOW);
  const chart = rfpOverview(db, rfp_id, { now: NOW })!.run!;
  const leadership = leadershipInsights(db, NOW).due.find((d) => d.rfp_id === rfp_id)!;
  const acts = rfpActs(db, teamViewer(), rfp_id, NOW);
  return {
    send: qa.state === "ready" ? qa.questions : qa.state === "not_ready" ? qa.questions - qa.notDone : null,
    checklist: checklist.ok,
    stage_bar_and_tile: frame.facts.done,
    owners: owners.people.reduce((n, p) => n + p.done, 0) + owners.unowned.done,
    chart: chart.done.at(-1)?.[1] ?? 0,
    leadership: leadership.done,
    draft_list: answerRows(db, rfp_id, []).filter((r) => filterOf(r) === "approved").length,
    final_qa: qa.state,
    today_offers_final_qa_step: acts.some((a) => a.kind === "start_final_qa"),
  };
}

describe("a question is done (D-480)", () => {
  it("every reader gives the same count", () => {
    const { db, rfp_id } = seed();
    expect(readers(db, rfp_id)).toEqual({ send: 3, checklist: true, stage_bar_and_tile: 3, owners: 3, chart: 3, leadership: 3, draft_list: 3, final_qa: "ready", today_offers_final_qa_step: true });
    expect(doneCounts(db, rfp_id)).toEqual({ questions: 3, done: 3, drafted: 3, written: 1, approved: 1, toApprove: 0 });
  });

  it("owner rows add up to the RFP, with nobody's questions under no owner", () => {
    const { db, rfp_id } = seed();
    const by = doneByOwner(db, rfp_id);
    expect(by.get(NEIL)).toMatchObject({ questions: 2, done: 2 });
    expect(by.get(null)).toMatchObject({ questions: 1, done: 1 });
  });

  it("reads the latest version: a newer draft over an approval is not done", () => {
    const { db, rfp_id, written, answer } = seed();
    answer(written.requirement_id, 2, "drafted", "2026-11-11T10:00:00.000Z");
    expect(readers(db, rfp_id)).toMatchObject({ send: 2, checklist: false, stage_bar_and_tile: 2, owners: 2, chart: 2, leadership: 2, draft_list: 2, final_qa: "not_ready" });
    expect(doneCounts(db, rfp_id)).toMatchObject({ done: 2, approved: 0, toApprove: 1 });
  });

  it("a latest answer still not started is no written answer and no draft (D-481 step 3, Today's draft_assigned)", () => {
    const { db, rfp_id, written, answer } = seed();
    answer(written.requirement_id, 2, "not_started", "2026-11-11T10:00:00.000Z");
    expect(questionStates(db, rfp_id).find((s) => s.requirement_id === written.requirement_id)).toMatchObject({ written: false, drafted: false, done: false });
    answer(written.requirement_id, 3, "drafted", "2026-11-11T11:00:00.000Z");
    expect(questionStates(db, rfp_id).find((s) => s.requirement_id === written.requirement_id)).toMatchObject({ written: true, drafted: true, done: false });
  });

  it("an answer sent back after approval is not done", () => {
    const { db, rfp_id, written, answer } = seed();
    answer(written.requirement_id, 2, "needs_domain_review", "2026-11-11T10:00:00.000Z");
    expect(readers(db, rfp_id)).toMatchObject({ send: 2, stage_bar_and_tile: 2, owners: 2, chart: 2, leadership: 2 });
  });

  it("a File upload with its slot filled is done while its written text is still a draft", () => {
    const { db, rfp_id, upload, answer } = seed();
    answer(upload.requirement_id, 1, "drafted");
    expect(questionStates(db, rfp_id).find((s) => s.requirement_id === upload.requirement_id)).toMatchObject({ done: true, approved: false, slotFilled: true });
    expect(readers(db, rfp_id)).toMatchObject({ send: 3, stage_bar_and_tile: 3, owners: 3, chart: 3, leadership: 3 });
  });

  it("an untied form is not done", () => {
    const { db, rfp_id, form } = seed();
    db.update(exhibit_ties).set({ untied_at: "2026-11-11T11:00:00.000Z" }).run();
    expect(questionStates(db, rfp_id).find((s) => s.requirement_id === form.requirement_id)).toMatchObject({ done: false });
    expect(readers(db, rfp_id)).toMatchObject({ send: 1, stage_bar_and_tile: 1, owners: 1, chart: 1, leadership: 1, draft_list: 1 });
  });
});

const SRC = join(__dirname, "../..");
const HOME = "lib/review/approved.ts";
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("the approved rule is spelled out once (D-480)", () => {
  // "approved" next to "final" on one line is a copy of the rule; import isApprovedStatus (./approved) or questionStates.
  it("no other file checks for approved or final itself", () => {
    const copies: string[] = [];
    for (const path of files(SRC)) {
      const rel = relative(SRC, path).replaceAll("\\", "/");
      if (rel === HOME || rel.startsWith("lib/domain/")) continue;
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/["']approved["']/.test(line) && /["']final["']/.test(line)) copies.push(`${rel}:${i + 1}`);
        });
    }
    expect(copies).toEqual([]);
  });

  // An answer's status compared to "approved" alone is the same rule spelled half-way. Notes on the buyer's matrix,
  // policy entries and retention values have an "approved" status of their own and are not answers.
  const OTHER_APPROVED = new Set(["components/matrix/matrix-view.tsx", "lib/export/matrix.ts", "lib/export/matrix-notes.ts", "lib/policy/policy-view.ts", "lib/retention/purge.ts"]);
  it("no other file compares an answer's status to approved alone", () => {
    const one = /status\s*(===|!==)\s*["']approved["']|["']approved["']\s*(===|!==)\s*[\w.?]*status|status,\s*["']approved["']\)|status\s*(=|!=|<>)\s*'approved'/;
    const copies: string[] = [];
    for (const path of files(SRC)) {
      const rel = relative(SRC, path).replaceAll("\\", "/");
      if (rel === HOME || rel.startsWith("lib/domain/") || OTHER_APPROVED.has(rel)) continue;
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (one.test(line)) copies.push(`${rel}:${i + 1}`);
        });
    }
    expect(copies).toEqual([]);
  });
});
