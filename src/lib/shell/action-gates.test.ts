import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every server action checks who is acting: `acting()`, `writer()` or `superAdmin()`, called in
 * the action itself or in a helper in the same file that the action calls. A server action is a
 * public endpoint once the page that uses it ships, so a missing gate lets a viewer (or anyone
 * with the site password) run it.
 *
 * The few actions that are deliberately open are listed here with the reason.
 */
const OPEN: Record<string, string> = {
  "app/admin-actions.ts unlockAdmin": "checks the admin password itself",
  "app/sign-in/actions.ts signInAction": "signing in",
  "app/sign-in/actions.ts firstAdminAction": "first super admin; refuses once one exists",
  "app/sign-in/actions.ts acceptInviteAction": "authenticated by the invite token",
  "app/sign-in/actions.ts signOutAction": "signing out",
  "app/r/[token]/actions.ts recordReviewAction": "authenticated by the review link's token (D-046)",
  "app/r/[token]/actions.ts recordExpertAnswerAction": "authenticated by the review link's token (D-046)",
  "app/r/[token]/actions.ts recordRouteAnswerAction": "authenticated by the review link's token (D-046, D-176)",
  "app/content/[id]/actions.ts findEntries": "read-only search",
  "app/content/actions.ts suggestedEntriesFor": "read-only",
  "app/content/bulk-actions.ts replacePreview": "read-only preview",
  "app/content/search/actions.ts composeLibraryAnswer": "Search and ask: a read viewers may use",
  "app/settings/crm/actions.ts previewCrmImport": "read-only preview",
  "lib/shell/palette-action.ts searchPaletteAction": "read-only search",
  "app/settings/zone-actions.ts saveMyZoneAction": "a person's own time zone, for them alone (D-164)",
};
// D-131: getting started records only where each person is in it, for them alone (who() checks site access).
const OPEN_FILES: Record<string, string> = { "app/onboarding-actions.ts": "per-person onboarding state (D-131)" };

const GATE = /\b(acting|writer|superAdmin)\s*\(/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Top-level functions in a file, by name, with their bodies (up to the next top-level declaration). */
function functions(src: string): Array<{ name: string; exported: boolean; body: string }> {
  const starts = [...src.matchAll(/^(export )?(?:async )?function (\w+)|^(export )?const (\w+) = (?:async )?\(/gm)];
  return starts.map((m, i) => ({
    name: m[2] ?? m[4],
    exported: Boolean(m[1] ?? m[3]),
    body: src.slice(m.index! + m[0].length, starts[i + 1]?.index ?? src.length),
  }));
}

/** Exported actions in a "use server" file that reach no gate, directly or through a local helper. */
function ungated(src: string): string[] {
  const fns = functions(src);
  const gated = new Set(fns.filter((f) => GATE.test(f.body)).map((f) => f.name));
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of fns) {
      if (gated.has(f.name)) continue;
      if ([...gated].some((g) => new RegExp(`\\b${g}\\s*\\(`).test(f.body))) {
        gated.add(f.name);
        grew = true;
      }
    }
  }
  return fns.filter((f) => f.exported && !gated.has(f.name)).map((f) => f.name);
}

describe("server action gates", () => {
  const src = join(process.cwd(), "src");
  const files = sources(src).filter((file) => /^\s*["']use server["']/.test(readFileSync(file, "utf8")));

  it("finds the server actions", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it("gates every server action, or lists why it is open", () => {
    const offenders = files.flatMap((file) => {
      const rel = relative(src, file);
      if (OPEN_FILES[rel]) return [];
      return ungated(readFileSync(file, "utf8"))
        .map((name) => `${rel} ${name}`)
        .filter((key) => !OPEN[key]);
    });
    expect(offenders).toEqual([]);
  });

  it("lists no open action that no longer exists or is now gated", () => {
    const stale = Object.keys(OPEN).filter((key) => {
      const [rel, name] = key.split(" ");
      const file = files.find((f) => relative(src, f) === rel);
      return !file || !ungated(readFileSync(file, "utf8")).includes(name);
    });
    expect(stale).toEqual([]);
  });

  it("follows a gate through a local helper", () => {
    const code = `"use server";\nasync function actor() { return writer(); }\nexport async function a() { await actor(); }\nexport async function b() { return 1; }\n`;
    expect(ungated(code)).toEqual(["b"]);
  });
});
