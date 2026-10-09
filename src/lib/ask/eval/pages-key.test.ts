import type { LanguageModelV4CallOptions } from "@ai-sdk/provider";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { manual, pageList, PAGES_PLACEHOLDER } from "../manual";
import { VIEWS } from "../views";
import { stepKey } from "./replay";

// D-184: a stored step is keyed on the manual as `pages: "placeholder"` renders it, so a page added to the app doesn't move every stored step.

const NOW = new Date("2026-10-09T12:00:00Z");
const as = (role: Principal["role"]): Principal => ({ person_id: "p-neil", actor_id: "neil.brooks", role, via: "ask", correlation_id: "t" });
const sent = (system: string) => ({ prompt: [{ role: "system", content: system }, { role: "user", content: [{ type: "text", text: "Where is the plan?" }] }] }) as LanguageModelV4CallOptions;
const scope = { scenario: "S1-90", model: "gpt-6-sol" };

describe("the manual's page list in a stored step's key (D-184)", () => {
  it("keys every manual Ask is sent as the manual with its page list as the placeholder", () => {
    for (const role of ["writer", "viewer", "super_admin"] as const)
      for (const acts of [false, true])
        for (const blocks of [false, true]) {
          const opts = { now: NOW, acts, blocks };
          const sentText = manual(openDb(":memory:"), as(role), opts);
          const keyed = manual(openDb(":memory:"), as(role), { ...opts, pages: "placeholder" });
          expect(sentText).not.toContain(PAGES_PLACEHOLDER);
          expect(keyed).toContain(`# Other pages\n${PAGES_PLACEHOLDER}\n\n# Today\n`);
          expect(keyed.replace(PAGES_PLACEHOLDER, pageList())).toBe(sentText);
          expect(stepKey(sent(sentText), scope).key).toBe(stepKey(sent(keyed), scope).key);
          expect(stepKey(sent(sentText), scope).pages).not.toBeNull();
        }
  });

  it("keeps a step's key when a page is added, and its list's hash says the list changed", () => {
    const added = [...VIEWS, { ...VIEWS[0], route: "/settings/new-page", title: "A new page" }];
    const before = stepKey(sent(manual(openDb(":memory:"), as("writer"), { now: NOW })), scope);
    const after = stepKey(sent(manual(openDb(":memory:"), as("writer"), { now: NOW, views: added })), { ...scope, pages: pageList(added) });
    expect(pageList(added)).toContain("- /settings/new-page: A new page");
    expect(after.key).toBe(before.key);
    expect(after.pages).not.toBe(before.pages);
  });

  it("keeps everything else in the key, and cuts nothing from text with no page list", () => {
    const text = manual(openDb(":memory:"), as("writer"), { now: NOW });
    expect(stepKey(sent(text.replace("# Today", "# Today, briefly")), scope).key).not.toBe(stepKey(sent(text), scope).key);
    expect(stepKey(sent("Revise the answer to #34."), scope).pages).toBeNull();
  });
});
