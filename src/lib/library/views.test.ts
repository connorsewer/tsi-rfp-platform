import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { accounts, people } from "@/lib/domain/schema";
import { cleanParams, sameParams } from "./view-params";
import { archiveView, assignView, assignablePeople, checkArchive, checkAssign, listViews, saveView, type ViewActor } from "./views";

function person(db: Db, name: string, actor_id: string, role: ViewActor["role"] | null, off = false): ViewActor {
  const p = db.insert(people).values({ name }).returning().get();
  if (role) db.insert(accounts).values({ person_id: p.person_id, actor_id, role, turned_off_at: off ? "2026-10-01T00:00:00Z" : null }).run();
  return { person_id: p.person_id, actor_id, role: role ?? "viewer" };
}

function setup() {
  const db = openDb(":memory:");
  return {
    db,
    nikki: person(db, "Nikki Parker", "nikki.parker", "super_admin"),
    joanna: person(db, "Joanna Reyes", "joanna.reyes", "writer"),
    neil: person(db, "Neil Ortiz", "neil.ortiz", "writer"),
    vic: person(db, "Vic Viewer", "vic.viewer", "viewer"),
    dana: person(db, "Dana Whitfield", "", null),
    gone: person(db, "Gone Person", "gone.person", "writer", true),
  };
}

const ARM = { cleanup: "facts", lob: "ARM" };

describe("D-264 saved Library views", () => {
  it("keeps only the Library's own params, each valid", () => {
    expect(cleanParams({ cleanup: "facts", lob: " ARM ", queue: "nope", sort: "used", all: "yes", q: "mfa", evil: "x", owner: 3 })).toEqual({ cleanup: "facts", lob: "ARM", sort: "used" });
    expect(cleanParams(["cleanup"])).toEqual({});
    expect(cleanParams(null)).toEqual({});
    expect(sameParams({ a: "1", b: "2" }, { b: "2", a: "1" })).toBe(true);
    expect(sameParams({ a: "1" }, { a: "1", b: "2" })).toBe(false);
  });

  it("a super admin saves a view for a writer, who sees it with names, not ids", () => {
    const { db, nikki, joanna } = setup();
    const r = saveView(db, { name: "ARM facts to check", params: ARM, assignee_id: joanna.person_id }, nikki);
    expect(r).toMatchObject({ ok: true, message: "View saved and assigned to Joanna Reyes." });
    expect(listViews(db)).toEqual([expect.objectContaining({ name: "ARM facts to check", params: ARM, assigneeId: joanna.person_id, assigneeName: "Joanna Reyes", createdByName: "Nikki Parker" })]);
  });

  it("refuses a view with no filters, no name, a taken name, or a person who cannot sign in to write", () => {
    const { db, nikki, vic, dana, gone } = setup();
    expect(saveView(db, { name: "Everything", params: { sort: "used" }, assignee_id: null }, nikki)).toMatchObject({ ok: false, message: expect.stringContaining("at least one filter") });
    expect(saveView(db, { name: "  ", params: ARM, assignee_id: null }, nikki)).toMatchObject({ ok: false, message: "Give the view a name." });
    saveView(db, { name: "ARM facts", params: ARM, assignee_id: null }, nikki);
    expect(saveView(db, { name: "arm FACTS", params: { lob: "HC" }, assignee_id: null }, nikki)).toMatchObject({ ok: false, message: expect.stringContaining("already") });
    for (const p of [vic, dana, gone]) expect(saveView(db, { name: `For ${p.actor_id}`, params: ARM, assignee_id: p.person_id }, nikki)).toMatchObject({ ok: false });
    expect(assignablePeople(db).map((p) => p.name)).toEqual(["Joanna Reyes", "Neil Ortiz", "Nikki Parker"]);
  });

  it("a writer keeps their views to themselves or nobody, and cannot touch someone else's", () => {
    const { db, nikki, joanna, neil } = setup();
    expect(saveView(db, { name: "Mine", params: ARM, assignee_id: neil.person_id }, joanna)).toMatchObject({ ok: false, message: "Only a super admin assigns a view to someone else." });
    const own = saveView(db, { name: "Mine", params: ARM, assignee_id: joanna.person_id }, joanna);
    expect(own.ok).toBe(true);
    const theirs = saveView(db, { name: "Nikki's", params: { lob: "HC" }, assignee_id: null }, nikki);
    if (!own.ok || !theirs.ok) throw new Error("setup");
    // The preview card asks the same question the press does, so Ask never shows a card that refuses when pressed.
    expect(checkAssign(db, { view_id: theirs.id, assignee_id: joanna.person_id }, joanna)).toBe("Only a super admin reassigns someone else's view.");
    expect(checkArchive(db, { view_id: theirs.id }, joanna)).toBe("Only a super admin archives someone else's view.");
    expect(assignView(db, { view_id: theirs.id, assignee_id: joanna.person_id }, joanna)).toMatchObject({ ok: false });
    expect(archiveView(db, { view_id: theirs.id }, joanna)).toMatchObject({ ok: false, message: "Only a super admin archives someone else's view." });
    expect(assignView(db, { view_id: own.id, assignee_id: null }, joanna)).toMatchObject({ ok: true, message: "Nobody is assigned “Mine” now." });
    expect(assignView(db, { view_id: own.id, assignee_id: null }, joanna)).toMatchObject({ ok: false });
  });

  it("a viewer changes nothing", () => {
    const { db, nikki, vic } = setup();
    expect(saveView(db, { name: "Peek", params: ARM, assignee_id: null }, vic)).toMatchObject({ ok: false, message: "A viewer cannot change the Library's views." });
    const r = saveView(db, { name: "ARM", params: ARM, assignee_id: null }, nikki);
    if (!r.ok) throw new Error("setup");
    expect(archiveView(db, { view_id: r.id }, vic)).toMatchObject({ ok: false });
    expect(assignView(db, { view_id: r.id, assignee_id: vic.person_id }, vic)).toMatchObject({ ok: false });
  });

  it("archiving takes a view out of the menu and frees its name", () => {
    const { db, nikki, neil } = setup();
    const r = saveView(db, { name: "ARM", params: ARM, assignee_id: neil.person_id }, nikki);
    if (!r.ok) throw new Error("setup");
    expect(archiveView(db, { view_id: r.id }, nikki)).toMatchObject({ ok: true, message: "“ARM” is archived." });
    expect(listViews(db)).toEqual([]);
    expect(assignView(db, { view_id: r.id, assignee_id: null }, nikki)).toMatchObject({ ok: false, message: expect.stringContaining("archived") });
    expect(saveView(db, { name: "ARM", params: ARM, assignee_id: null }, nikki).ok).toBe(true);
  });
});
