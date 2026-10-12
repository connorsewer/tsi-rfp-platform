import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACTION_GATES } from "./action-gates";
import { whoCan, whoCanLine } from "./who-can-words";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

const src = join(process.cwd(), "src");
const sites = sources(src).flatMap((path) => {
  const text = readFileSync(path, "utf8");
  return [...text.matchAll(/<WhoCan\b([^>]*?)\/?>/g)].map((m) => ({ file: path.slice(src.length + 1), attrs: m[1], action: /action="([^"]+)"/.exec(m[1])?.[1] ?? null }));
});

describe("who can (design audit B6 review)", () => {
  it("reads the role words from the act's gate", () => {
    expect(whoCan("app/rfps/[rfp_id]/submission/actions.ts submitOutcome")).toBe("writers and super admins");
    expect(whoCan("app/rfps/[rfp_id]/decision/actions.ts reviseBidDecision")).toBe("a super admin");
    expect(whoCan("app/rfps/[rfp_id]/plan/actions.ts submitKickoffQuestions")).toBe("a super admin");
    expect(whoCan("app/settings/crm/actions.ts runCrmWrite")).toBe("a super admin");
    expect(whoCanLine("app/rfps/[rfp_id]/submission/actions.ts submitOutcome", "record outcomes")).toBe("Only writers and super admins can record outcomes.");
  });

  it("names who can take an act, and the stricter branch it once had is an act of its own", () => {
    // Intake's review routed to someone new behind a super admin's gate; adding them is its own act now (slice D).
    expect(ACTION_GATES["app/intake/actions.ts review"]).toEqual(["writer"]);
    expect(whoCan("app/intake/actions.ts review")).toBe("writers and super admins");
    expect(whoCan("app/intake/actions.ts addRoutePerson")).toBe("a super admin");
  });

  it("refuses an act it has no gate for, or one every reader may take", () => {
    expect(() => whoCan("app/nowhere.ts nothing")).toThrow();
    expect(() => whoCan("app/content/actions.ts suggestedEntriesFor")).toThrow();
  });

  it("holds every WhoCan in the tree to a real, gated action", () => {
    expect(sites.length).toBeGreaterThan(15);
    for (const site of sites) {
      expect(site.action, `${site.file}: WhoCan names no action`).not.toBeNull();
      expect(() => whoCan(site.action!), `${site.file}: ${site.action}`).not.toThrow();
      expect(site.attrs, `${site.file}: the act is words after "can"`).toMatch(/act="[a-z]/);
    }
  });
});
