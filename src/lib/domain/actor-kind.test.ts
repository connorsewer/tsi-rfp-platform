import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { openDb } from "./db";
import { recordEvent } from "./events";
import * as S from "./schema";
import { actorKinds, ensureDemoActor, KIND_TYPE, notSignetsOwn, kindAtWrite, kindOf, LEGACY_PERSON_IDS, MODULE_PREFIXES, startsWithModule, typeByRule } from "./actor-kind";
import { actorIdFor } from "@/lib/auth/accounts";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { FIXTURE_PEOPLE } from "@/test/fixture-people";
import { clearFixturePeople } from "@/test/people";

const root = process.cwd();

/** Every literal `actor_id: "x.y"` the code writes under, outside tests. */
function literalActorIds(): string[] {
  const out = new Set<string>();
  const walk = (dir: string) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (d.name !== "node_modules" && d.name !== "__fixtures__") walk(p);
      } else if (/\.tsx?$/.test(d.name) && !/\.test\.tsx?$/.test(d.name)) {
        for (const m of fs.readFileSync(p, "utf8").matchAll(/actor_id: "([a-zA-Z][\w-]*\.[\w.-]+)"/g)) out.add(m[1]);
      }
    }
  };
  walk(path.join(root, "src"));
  walk(path.join(root, "scripts"));
  return [...out].sort();
}

describe("who acted, from the actor id (D-447)", () => {
  it("reads an agent, a person, the CRM and Signet from the id alone", () => {
    const persons = new Set(["nikki.parker", "0d26f028-c325-42cb-8a38-4b051859ab83"]);
    expect(kindOf("agent.bid-assistant", persons)).toBe("agent");
    expect(kindOf("nikki.parker", persons)).toBe("person");
    expect(kindOf("0d26f028-c325-42cb-8a38-4b051859ab83", persons)).toBe("person");
    expect(kindOf("former.0d26f028", persons)).toBe("person");
    expect(kindOf("crm.sync", persons)).toBe("integration");
    expect(kindOf("chain.ocr", persons)).toBe("system");
    expect(kindOf("joanna.neal", persons)).toBe("system");
  });

  it("keeps one id from before sign-in ids, and no more", () => {
    expect([...LEGACY_PERSON_IDS]).toEqual(["Connor Laughlin"]);
  });

  it("gives the same answer in SQL as in code, for every kind of id", () => {
    const db = openDb(":memory:");
    clearFixturePeople(db);
    const p = db.insert(S.people).values({ name: "Nikki Parker" }).returning().get();
    db.insert(S.accounts).values({ person_id: p.person_id, actor_id: "nikki.parker", role: "writer" }).run();
    const expert = db.insert(S.people).values({ name: "Dana Expert" }).returning().get();
    const ids = ["agent.bid-assistant", "nikki.parker", expert.person_id, "former.x", "Connor Laughlin", "crm.sync", "chain.ocr", "joanna.neal", "agent", "crm", "former"];
    const persons = actorKinds(db);
    for (const id of ids) {
      const type = db.get<{ type: string }>(sql`select ${typeByRule(sql`${id}`)} as type`)!.type;
      expect([id, type]).toEqual([id, KIND_TYPE[kindOf(id, persons)]]);
      expect([id, KIND_TYPE[kindAtWrite(db, id)]]).toEqual([id, KIND_TYPE[kindOf(id, persons)]]);
    }
  });

  it("prepares the writer's lookup once for each database, however many events it writes", () => {
    const a = openDb(":memory:");
    const b = openDb(":memory:");
    const prepareA = vi.spyOn(a.$client, "prepare");
    const prepareB = vi.spyOn(b.$client, "prepare");
    for (let i = 0; i < 5; i++) kindAtWrite(a, `x.y${i}`);
    for (let i = 0; i < 3; i++) kindAtWrite(b, `x.y${i}`);
    expect(prepareA).toHaveBeenCalledTimes(1);
    expect(prepareB).toHaveBeenCalledTimes(1);
  });

  it("names every id Signet writes as itself, and none of them is a person's", () => {
    const literal = literalActorIds();
    const people = new Set<string>([...FIXTURE_PEOPLE, "nikki.parker", "joana.ramos"]);
    const own = literal.filter((id) => !people.has(id));
    // Signet's own ids each start with its module (Code, D-447: extract.run, intake.selfcheck, library.coverage, retrieve.import, library.carry).
    for (const id of ["extract.run", "intake.selfcheck", "library.coverage", "retrieve.import"]) expect(own).toContain(id);
    for (const id of own) if (!id.startsWith("agent.") && !id.startsWith("crm.")) expect([id, startsWithModule(id) || id.startsWith("demo.") || id.startsWith("zoho.")]).toEqual([id, true]);
    for (const id of own) expect([id, people.has(id)]).toEqual([id, false]);
  });

  it("holds the module list to the folders, and never makes a sign-in id that starts with one", () => {
    const folders = fs.readdirSync(path.join(root, "src/lib"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    for (const f of folders) expect([f, MODULE_PREFIXES.has(f)]).toEqual([f, true]);
    const db = openDb(":memory:");
    expect(actorIdFor(db, "Agent Smith")).toBe("agent-smith");
    expect(actorIdFor(db, "Chain Ocr")).toBe("chain-ocr");
    expect(actorIdFor(db, "Nikki Parker")).toBe("nikki.parker");
    expect(startsWithModule(actorIdFor(db, "Library Jones"))).toBe(false);
  });

  it("stores the rule's word for a person with an account, and for an expert with only a People row", () => {
    const db = openDb(":memory:");
    const expert = db.insert(S.people).values({ name: "Dana Expert" }).returning().get();
    const write = (actor_id: string) => recordEvent(db, { correlation_id: "c", event_type: "rfp.created", actor_id, rfp_id: null }).actor_type;
    expect(write(expert.person_id)).toBe("user");
    expect(write("intake.classifyIntake")).toBe("system");
  });

  it("with sign-in off, a file database always has the press actor on People, so Undo counts her work", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "d447-")), "rfp.sqlite");
    const prev = process.env.SIGN_IN;
    delete process.env.SIGN_IN;
    try {
      const db = openDb(file);
      expect(db.select().from(S.people).where(eq(S.people.person_id, DEMO_ACTOR_ID)).get()?.name).toBe("Nikki Parker");
      const press = recordEvent(db, { correlation_id: "c", rfp_id: null, event_type: "response_item.edited", actor_id: DEMO_ACTOR_ID, related_object_id: "answer-1" });
      expect(press.actor_type).toBe("user");
      // The Undo checks (draft, library, expert question) see her edit, so an Undo refuses over it.
      expect(db.select().from(S.workflow_events).where(and(eq(S.workflow_events.related_object_id, "answer-1"), notSignetsOwn())).all()).toHaveLength(1);
      // Opening again adds nothing.
      expect(ensureDemoActor(openDb(file))).toBe(false);
      expect(db.select().from(S.people).where(eq(S.people.name, "Nikki Parker")).all()).toHaveLength(1);
    } finally {
      if (prev === undefined) delete process.env.SIGN_IN;
      else process.env.SIGN_IN = prev;
    }
  });

  it("adds no row with sign-in on, or when an account already names the press actor", () => {
    const db = openDb(":memory:");
    clearFixturePeople(db);
    expect(ensureDemoActor(db, "on")).toBe(false);
    expect(db.select().from(S.people).all()).toEqual([]);
    const p = db.insert(S.people).values({ name: "Nikki Parker" }).returning().get();
    db.insert(S.accounts).values({ person_id: p.person_id, actor_id: DEMO_ACTOR_ID, role: "writer" }).run();
    expect(ensureDemoActor(db, undefined)).toBe(false);
    expect(db.select().from(S.people).all()).toHaveLength(1);
  });
});
