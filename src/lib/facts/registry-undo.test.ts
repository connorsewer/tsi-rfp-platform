import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { REGISTRY_REVERSERS } from "./registry-undo";

const by = { principal: { person_id: "p", actor_id: "p", role: "writer", via: "button", correlation_id: "u" }, undoes_turn: "t1" } as unknown as Parameters<(typeof REGISTRY_REVERSERS)["library.facts_changed"]>[2];

describe("a reading of the answers after a fact changed (D-536)", () => {
  it("goes back with its value change, and refuses when no value change made it", () => {
    const db = openDb(":memory:");
    const read = (correlation_id: string) => {
      recordEvent(db, { correlation_id, event_type: "library.facts_changed", actor_type: "system", actor_id: "signet", related_object_type: "fact", related_object_id: "f1", metadata: {} });
      return db.select().from(S.workflow_events).all().at(-1)!;
    };
    expect(REGISTRY_REVERSERS["library.facts_changed"](db, read("import-1"), by)).toMatchObject({ ok: false });
    recordEvent(db, { correlation_id: "c1", event_type: "fact.value_changed", actor_type: "system", actor_id: "signet", related_object_type: "fact", related_object_id: "f1", metadata: {} });
    expect(REGISTRY_REVERSERS["library.facts_changed"](db, read("c1"), by)).toEqual({ ok: true });
  });
});
