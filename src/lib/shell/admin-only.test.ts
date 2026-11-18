import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { definitions } from "@/lib/actions/registry";
import { ACTION_GATES, ADMIN_ONLY } from "./action-gates";
import { scanServerActions } from "./action-scan";

/**
 * D-536: anyone who can write may edit. An act stays a super admin's only with a reason in
 * `ADMIN_ONLY`, so a super-admin gate nobody listed fails here.
 */
describe("super-admin-only acts", () => {
  const served = scanServerActions(join(process.cwd(), "src"));
  const keyOf = (action: string) => served[action] ?? action;
  const gated = [
    ...Object.entries(ACTION_GATES)
      .filter(([, gates]) => gates.includes("superAdmin"))
      .map(([action]) => keyOf(action)),
    ...definitions()
      .filter((d) => d.who === "super_admin")
      .map((d) => d.name),
  ];

  it("lists every super-admin gate with its reason", () => {
    expect([...new Set(gated)].filter((k) => !ADMIN_ONLY[k]).sort()).toEqual([]);
  });

  it("lists no act that is gone or that any writer may now run", () => {
    expect(Object.keys(ADMIN_ONLY).filter((k) => !gated.includes(k))).toEqual([]);
  });
});
