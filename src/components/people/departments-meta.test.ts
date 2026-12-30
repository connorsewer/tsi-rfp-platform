import { describe, expect, it } from "vitest";
import { departmentsMeta } from "./departments-meta";

const rows = (...members: number[]) => members.map((n) => ({ members: Array.from({ length: n }) }));

describe("departmentsMeta (D-449)", () => {
  it("says once how many departments have no members", () => {
    expect(departmentsMeta([])).toBeUndefined();
    expect(departmentsMeta(rows(2, 1))).toBe("2 departments");
    expect(departmentsMeta(rows(0, 0, 0, 0, 0))).toBe("5 departments, none has members yet");
    expect(departmentsMeta(rows(0))).toBe("1 department, no members yet");
    expect(departmentsMeta(rows(0, 0, 0, 1, 2))).toBe("3 of 5 departments have no members");
    expect(departmentsMeta(rows(0, 1))).toBe("1 of 2 departments has no members");
  });
});
