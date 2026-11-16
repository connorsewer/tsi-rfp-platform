import { describe, expect, it } from "vitest";
import { mayAdminister, mayEdit, mayRun } from "./may";

describe("D-536 may", () => {
  it("lets writers and super admins edit, and keeps viewers read-only", () => {
    expect([mayEdit("writer"), mayEdit("super_admin"), mayEdit("viewer")]).toEqual([true, true, false]);
  });
  it("keeps administering to super admins", () => {
    expect([mayAdminister("writer"), mayAdminister("super_admin"), mayAdminister("viewer")]).toEqual([false, true, false]);
  });
  it("runs a writer's act for any editor and a super admin's act for a super admin alone", () => {
    expect([mayRun("writer", "writer"), mayRun("writer", "viewer"), mayRun("super_admin", "writer"), mayRun("super_admin", "super_admin")]).toEqual([true, false, false, true]);
  });
});
