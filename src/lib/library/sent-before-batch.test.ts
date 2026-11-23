import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { bulkTrustDecision, undoBulkChange } from "./bulk";
import { lastSentBeforeBatch, readFirstReason, SENT_BEFORE_NOTE, sentBeforeBatch } from "./sent-before-batch";

const NOW = new Date("2026-11-04T12:00:00Z");
const PLAIN =
  "Our compliance department reviews every letter template and call script before use, and every collector completes training on consumer protection laws before working any account.";

function person(db: Db, name: string) {
  return db.insert(S.people).values({ name }).returning().get().person_id;
}

function entry(db: Db, title: string, body: string, owner: string | null, used = 0) {
  return db
    .insert(S.content_items)
    .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: `h-${title}`, origin: "responsive_export", owner_id: owner, usage_count: used })
    .returning()
    .get().content_item_id;
}

let n = 0;
function shipped(db: Db, item: string, buyer: string, on: string, body: string) {
  n++;
  db.insert(S.shipped_answers)
    .values({ bid_key: `Government/${buyer}`, buyer, shipped_on: on, kind: "question", question: `Q${n}`, answer_text: body, piece_hash: `p${n}`, source_file: `${buyer}.docx`, ordinal: n, content_item_id: item, match: "same" })
    .run();
}

describe("Sent before batch (D-378 PR 2)", () => {
  it("lists one owner's Sent before entries with their bids, and sets apart the ones to read first", () => {
    const db = openDb(":memory:");
    const lisa = person(db, "Lisa");
    const neil = person(db, "Neil");
    const plain = entry(db, "Training", PLAIN, lisa, 9);
    const figure = entry(db, "Contact rate", `${PLAIN} Our right party contact rate is 38%.`, lisa, 20);
    const other = entry(db, "Disputes", PLAIN, neil);
    const none = entry(db, "Cease and desist", PLAIN, null);
    for (const id of [plain, figure, other, none]) {
      shipped(db, id, "Denver Health", "2026-03-01", PLAIN);
      shipped(db, id, "City of Oakland", "2026-08-15", PLAIN);
    }

    const b = sentBeforeBatch(db, { owner: lisa, now: NOW });
    expect(b.ready.map((i) => i.id)).toEqual([plain]);
    expect(b.read_first.map((i) => [i.id, i.read_first])).toEqual([[figure, "States a number"]]);
    expect(b.ready[0].bids).toEqual([
      { name: "City of Oakland", at: "2026-08-15", won: false },
      { name: "Denver Health", at: "2026-03-01", won: false },
    ]);
    expect(b.per_owner.get(lisa)).toBe(2);
    expect(b.per_owner.get(neil)).toBe(1);
    expect(b.per_owner.get("none")).toBe(1);
    expect(sentBeforeBatch(db, { owner: null, now: NOW }).ready.map((i) => i.id)).toEqual([none]);
    expect(sentBeforeBatch(db, { now: NOW }).ready).toHaveLength(3);
  });

  it("names why an answer should be read first", () => {
    expect(readFirstReason("TSI holds a SOC 2 Type II report.")).toBe("Names a certification");
    expect(readFirstReason("Our NMLS license number is 1234567.")).toBe("States licenses or bonds");
    expect(readFirstReason("TSI is licensed to collect in every state that requires it.")).toBe("States licenses or bonds");
    expect(readFirstReason("TSI will indemnify the client against claims.")).toBe("Sets a contract term");
    expect(readFirstReason("We work 1,200 accounts a day.")).toBe("States a number");
    expect(readFirstReason("Fees start at $12 per account.")).toBe("States a number");
    expect(readFirstReason("Founded in 1970, TSI trains every collector.")).toBeNull();
    expect(readFirstReason("Since March 2004, TSI has served utilities.")).toBeNull();
    expect(readFirstReason("We hold 2000 accounts for the state.")).toBe("States a number");
    expect(readFirstReason("Calls are answered within thirty seconds.")).toBe("States a number");
    expect(readFirstReason("Disputes are closed in ten business days.")).toBe("States a number");
    expect(readFirstReason("TSI has collected for twenty-five years.")).toBe("States a number");
    expect(readFirstReason("We meet the SLA for every client.")).toBe("Sets a contract term");
    expect(readFirstReason("Our platform uptime is reported each month.")).toBe("Sets a contract term");
    expect(readFirstReason("Notices go out by certified mail.")).toBeNull();
    expect(readFirstReason(PLAIN)).toBeNull();
  });

  it("confirms a batch under the person who pressed, and offers its Undo until it is undone", () => {
    const db = openDb(":memory:");
    const lisa = person(db, "Lisa");
    const neil = person(db, "Neil");
    const a = entry(db, "A", PLAIN, lisa);
    const b = entry(db, "B", PLAIN, lisa);
    for (const id of [a, b]) {
      shipped(db, id, "Denver Health", "2026-03-01", PLAIN);
      shipped(db, id, "City of Oakland", "2026-08-15", PLAIN);
    }
    expect(lastSentBeforeBatch(db, NOW)).toBeNull();
    const ids = sentBeforeBatch(db, { owner: lisa, now: NOW }).ready.map((i) => i.id);
    const r = bulkTrustDecision(db, { ids, choice: "approve_trusted", note: SENT_BEFORE_NOTE, actor_id: neil });
    expect(r.ok).toBe(true);
    const last = lastSentBeforeBatch(db, new Date());
    expect(last).toMatchObject({ actor_id: neil, entries: 2, batch_id: r.ok ? r.batch_id : "" });
    expect(sentBeforeBatch(db, { owner: lisa }).ready).toEqual([]);
    expect(undoBulkChange(db, { batch_id: last!.batch_id, actor_id: lisa, may_edit: true }).ok).toBe(true);
    expect(lastSentBeforeBatch(db, new Date())).toBeNull();
  });
});
