import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { people, review_requests } from "@/lib/domain/schema";
import { openActs } from "@/lib/today/acts";
import { intakeQueue } from "@/lib/today/detail";
import { recordReview, resolveReviewLink } from "@/lib/review/review-links";
import { createIntakeEvent, reviewIntake } from "./intake";
import { createRouteLink, recordRouteAnswer, routeNote, routeStatus } from "./route-link";
import { teamViewer, viewerOf } from "@/lib/today/viewer";

const NIKKI = "nikki.parker";
// After the routing, which reviewIntake stamps with the clock.
const NOW = new Date(Date.now() + 60_000);
let db: Db;

beforeEach(() => {
  process.env.INTAKE_STAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "route-stage-"));
  db = openDb(":memory:");
});

function routed() {
  const lucien = db.insert(people).values({ name: "Lucien Shnayderman", email: "lucien@example.com" }).returning().get();
  const item = createIntakeEvent(db, {
    source_channel: "shared_mailbox",
    subject: "SERVICES DE COLLECTION DE CRÉANCES",
    sender: { name: "Université Concordia", email: "achats@concordia.example.com" },
    received_datetime: "2026-09-25T19:02:00.000Z",
    notes: "Solicitation CRW25298. Responses due 2026-10-15.",
    files: [{ original_filename: "Avis.pdf", buffer: Buffer.from("%PDF-1.4 notice") }],
  });
  reviewIntake(db, { intake_event_id: item.intake_event_id, review_outcome: "routed", reviewed_by: NIKKI, routed_to: lucien.person_id, reason: "Canada collections, your call." });
  return { lucien, item };
}

const token = (p: string) => p.replace("/r/", "");

describe("routing an intake item to anyone (D-176)", () => {
  it("makes a link and a full note for the person, and keeps the item on the router's Today", () => {
    const { lucien, item } = routed();
    const made = createRouteLink(db, { intake_event_id: item.intake_event_id, requested_by: NIKKI, now: NOW });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.path).toMatch(/^\/r\/[\w-]{40,}$/);
    expect(made.to_email).toBe("lucien@example.com");
    expect(made.note_body).toContain("Hi Lucien,");
    expect(made.note_body).toContain("What it is: SERVICES DE COLLECTION DE CRÉANCES");
    expect(made.note_body).toContain("Avis.pdf");
    expect(made.note_body).toContain("Canada collections, your call.");
    const note = routeNote(made.note_body, { url: `https://app.example${made.path}`, expires_at: made.expires_at, from_name: made.from_name });
    expect(note).toContain(`https://app.example${made.path}`);
    // Only the hash is stored.
    expect(db.select().from(review_requests).all().map((r) => r.token_hash)).not.toContain(token(made.path));

    const status = routeStatus(db, item.intake_event_id, NOW);
    expect(status?.person).toBe(lucien.name);
    expect(status?.link?.state).toBe("open");

    // The router sees it waiting; nobody else does.
    const waiting = openActs(db, teamViewer(), NOW).find((a) => a.kind === "routed_intake");
    expect(waiting?.group).toBe("waiting");
    expect(waiting?.waitingOn?.name).toBe("Lucien Shnayderman");
    expect(openActs(db, viewerOf({ actor_id: "someone.else" }), NOW).some((a) => a.kind === "routed_intake")).toBe(false);
  });

  it("asks the router again when no link went out or it lapsed", () => {
    const { item } = routed();
    expect(openActs(db, teamViewer(), NOW).find((a) => a.kind === "routed_intake")?.title).toBe("Send Lucien the link: SERVICES DE COLLECTION DE CRÉANCES");
    createRouteLink(db, { intake_event_id: item.intake_event_id, requested_by: NIKKI, now: NOW });
    const later = new Date(NOW.getTime() + 3 * 86_400_000);
    const act = openActs(db, teamViewer(), later).find((a) => a.kind === "routed_intake");
    expect(act?.title).toBe("No answer from Lucien: SERVICES DE COLLECTION DE CRÉANCES");
    expect(act?.group).not.toBe("waiting");
  });

  it("brings the person's answer back to the router as an act, with the matching suggestion", () => {
    const { item } = routed();
    const made = createRouteLink(db, { intake_event_id: item.intake_event_id, requested_by: NIKKI, now: NOW });
    if (!made.ok) throw new Error(made.message);
    expect(recordRouteAnswer(db, { token: token(made.path), answer: "pass", now: NOW }).ok).toBe(false);
    const r = recordRouteAnswer(db, { token: token(made.path), answer: "pass", note: "We don't collect in Quebec.", now: NOW });
    expect(r.ok).toBe(true);
    expect(recordRouteAnswer(db, { token: token(made.path), answer: "pursue", now: NOW }).ok).toBe(false);
    const act = openActs(db, teamViewer(), NOW).find((a) => a.kind === "routed_intake");
    expect(act?.title).toBe("Lucien says pass: SERVICES DE COLLECTION DE CRÉANCES");
    expect(act?.evidenceSummary).toContain("We don't collect in Quebec.");
    const [queued] = intakeQueue(db, [item.intake_event_id]);
    expect(queued.suggestedOutcome).toBe("passed_before_zoho");
    expect(queued.route?.answer?.value).toBe("pass");
    // Recording the outcome clears it.
    reviewIntake(db, { intake_event_id: item.intake_event_id, review_outcome: "passed_before_zoho", reviewed_by: NIKKI, reason: "Lucien: no Quebec collections." });
    expect(openActs(db, teamViewer(), NOW).some((a) => a.kind === "routed_intake")).toBe(false);
  });

  it("withdraws the old link when a new one is made, and refuses review actions on it", () => {
    const { item } = routed();
    const first = createRouteLink(db, { intake_event_id: item.intake_event_id, requested_by: NIKKI, now: NOW });
    const second = createRouteLink(db, { intake_event_id: item.intake_event_id, requested_by: NIKKI, now: NOW });
    if (!first.ok || !second.ok) throw new Error("no link");
    expect(resolveReviewLink(db, token(first.path), NOW).state).toBe("revoked");
    expect(resolveReviewLink(db, token(second.path), NOW).state).toBe("open");
    expect(recordReview(db, { token: token(second.path), action: "approve_accurate", now: NOW }).ok).toBe(false);
  });

  it("refuses a link for an item that isn't routed", () => {
    const item = createIntakeEvent(db, { source_channel: "shared_mailbox", subject: "x", sender: { name: "a", email: "a@b.c" }, received_datetime: "2026-09-25T19:02:00.000Z" });
    expect(createRouteLink(db, { intake_event_id: item.intake_event_id, requested_by: NIKKI }).ok).toBe(false);
    expect(db.select().from(people).where(eq(people.name, "nobody")).all()).toEqual([]);
  });
});
