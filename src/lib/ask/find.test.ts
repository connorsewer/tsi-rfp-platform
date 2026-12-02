import { clearFixturePeople } from "@/test/people";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { FIND_MAX, findPeople, inDocument, inPlan, nameMatches } from "./find";
import { manual } from "./manual";
import { askTools } from "./tools";
import { VIEWS } from "./views";

// Ask turns a name into the id an act takes, through the person's own views, and never more.

const W1: Principal = { person_id: "p-w1", actor_id: "wendy.one", role: "writer", via: "ask", correlation_id: "ask.wendy.one.t" };
const V1: Principal = { person_id: "p-v1", actor_id: "vic.one", role: "viewer", via: "ask", correlation_id: "ask.vic.one.t" };
const run = (t: unknown, input: unknown) => (t as { execute: (i: unknown, o: unknown) => Promise<unknown> }).execute(input, { toolCallId: "c", messages: [], context: {} }) as Promise<Record<string, unknown>>;

describe("names to ids (pure)", () => {
  it("matches each typed word to the start of a word of the name", () => {
    expect(nameMatches("Neil Brooks", "neil")).toBe(true);
    expect(nameMatches("Neil Brooks", "ne br")).toBe(true);
    expect(nameMatches("Danielle (Dani) Smathers", "dani")).toBe(true);
    expect(nameMatches("Neil Brooks", "eil")).toBe(false);
    expect(nameMatches("Neil Brooks", "")).toBe(false);
  });

  it("returns people by id and name only, capped", () => {
    const roster = Array.from({ length: FIND_MAX + 4 }, (_, i) => ({ person_id: `p${i}`, name: `Neil ${i}`, writes: true }));
    const found = findPeople(roster, "neil");
    expect(found).toHaveLength(FIND_MAX);
    expect(found[0]).toEqual({ id: "p0", label: "Neil 0", detail: null, opens: "/people" });
  });

  it("finds plan rows by title or owner from what the Plan view returned", () => {
    const plan = { tasks: [{ id: "t1", title: "Gates review", owner: null, due: null, status: "not_started" }, { id: "t2", title: "Pricing", owner: "Neil Brooks", due: null, status: "in_progress" }], milestones: [{ id: "m1", title: "Gates", planned: "2026-10-12T00:00:00.000Z", status: "not_started", owner: null }] };
    expect(inPlan(plan, "r1", "gates")).toEqual({
      tasks: [{ id: "t1", label: "Gates review", detail: "No owner · not_started", opens: "/rfps/r1/plan" }],
      milestones: [{ id: "m1", label: "Gates", detail: "2026-10-12 · not_started", opens: "/rfps/r1/plan" }],
    });
    expect(inPlan(plan, "r1", "neil").tasks.map((t) => t.id)).toEqual(["t2"]);
  });

  it("gives a Document section the id the section acts take, keeping the view's marked heading", () => {
    const title = { untrusted: true as const, source: "buyer_file" as const, text: "Security" };
    const found = inDocument({ sections: [{ section: "3", title }, { section: "4", title: { ...title, text: "Pricing" } }] }, [{ section_id: "h3", label: "3" }, { section_id: "h4", label: "4" }], "r1", "security");
    expect(found).toEqual([{ id: "h3", label: title, detail: "Section 3", opens: "/rfps/r1/drafting/document?section=3" }]);
    // A section the view didn't return is never found, whatever the outline holds.
    expect(inDocument({ sections: [] }, [{ section_id: "h3", label: "3" }], "r1", "3")).toEqual([]);
  });
});

describe("app_search's four new groups", () => {
  const db = openDb(":memory:");
  clearFixturePeople(db);
  const harbor = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor", issuer_name: "Harbor County", lifecycle_state: "drafting" }).returning().get();
  const other = db.insert(S.rfp_opportunities).values({ rfp_name: "Bay", issuer_name: "Bay City", lifecycle_state: "drafting" }).returning().get();
  db.insert(S.people).values({ person_id: "p-neil", name: "Neil Brooks" }).run();
  const task = db.insert(S.tasks).values({ rfp_id: harbor.rfp_id, task_type: "gates", title: "Gates review", start_at: "2026-10-12T00:00:00.000Z", due_at: "2026-10-14T00:00:00.000Z" }).returning().get();
  db.insert(S.tasks).values({ rfp_id: other.rfp_id, task_type: "gates", title: "Gates review", start_at: "2026-10-12T00:00:00.000Z", due_at: "2026-10-14T00:00:00.000Z" }).run();
  const milestone = db.insert(S.project_milestones).values({ rfp_id: harbor.rfp_id, milestone_type: "gates", title: "Gates done", planned_at: "2026-10-15T00:00:00.000Z" }).returning().get();

  it("finds a person, a task and a milestone on the RFP named, appended after the search box's own groups", async () => {
    const r = await run(askTools({ db, principal: W1, turn_id: "ask.wendy.one.t" }).app_search, { query: "gates", rfp_id: harbor.rfp_id });
    expect(Object.keys(r)).toEqual(["ok", "rfps", "questions", "questions_from", "answers", "library", "people", "tasks", "milestones", "sections"]);
    expect(r.tasks).toEqual([{ id: task.task_id, label: "Gates review", detail: "No owner · not_started", opens: `/rfps/${harbor.rfp_id}/plan`, rfp_id: harbor.rfp_id }]);
    expect(r.milestones).toMatchObject([{ id: milestone.milestone_id, rfp_id: harbor.rfp_id }]);
    const neil = await run(askTools({ db, principal: W1, turn_id: "ask.wendy.one.t" }).app_search, { query: "neil", rfp_id: harbor.rfp_id });
    expect(neil.people).toEqual([{ id: "p-neil", label: "Neil Brooks", detail: null, opens: "/people" }]);
  });

  it("without an RFP, reads the palette's recent open RFPs, and says which RFP each row is on", async () => {
    const r = await run(askTools({ db, principal: W1, turn_id: "ask.wendy.one.t" }).app_search, { query: "gates review" });
    expect((r.tasks as Array<{ rfp_id: string }>).map((t) => t.rfp_id).sort()).toEqual([harbor.rfp_id, other.rfp_id].sort());
  });

  it("finds nothing on a page the person's views don't read, the same as nothing there", async () => {
    const noPlan = VIEWS.filter((v) => v.route !== "/rfps/[rfp_id]/plan");
    const r = await run(askTools({ db, principal: W1, turn_id: "ask.wendy.one.t", views: noPlan }).app_search, { query: "gates", rfp_id: harbor.rfp_id });
    expect(r).toMatchObject({ tasks: [], milestones: [], sections: [] });
    const missing = await run(askTools({ db, principal: W1, turn_id: "ask.wendy.one.t" }).app_search, { query: "gates", rfp_id: "nope" });
    expect(missing).toMatchObject({ tasks: [], milestones: [], sections: [] });
  });

  it("lets a viewer find what they can read, and gives them no act to put a found id in", async () => {
    const tools = askTools({ db, principal: V1, turn_id: "ask.vic.one.t", conversation_id: "c1" });
    expect(((await run(tools.app_search, { query: "gates", rfp_id: harbor.rfp_id })).tasks as unknown[]).length).toBe(1);
    expect(Object.keys(tools).sort()).toEqual(["app_help", "app_search", "ask_clarify", "file_read", "library_search", "page_open", "page_read", "spend_mine", "told_buyer"]);
  });
});

describe("a found person is never the expert a question goes to", () => {
  it("is said where the model reads it: app_search's description and the manual an acting Ask runs under", () => {
    const db = openDb(":memory:");
    const tools = askTools({ db, principal: W1, turn_id: "ask.wendy.one.t", conversation_id: "c1" });
    expect(tools.app_search.description).toContain("A person found here is never the expert a question goes to: `to` is only ever someone the person picked with @.");
    expect(manual(db, W1, { acts: true })).toContain("An expert question goes only to someone the person picked with @, never to one you found.");
  });
});
