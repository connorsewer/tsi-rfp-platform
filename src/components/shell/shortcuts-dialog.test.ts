import { describe, expect, it } from "vitest";
import type { Entry } from "./keymap";
import { liveGroups } from "./shortcuts-dialog";

// D-100: the `?` sheet lists what the keymap holds now, Ask's keys included (WO-ask step 1 item 7).

let id = 0;
const entry = (over: Partial<Entry> & Pick<Entry, "keys" | "group" | "layer">): Entry => ({ id: ++id, order: id, enabled: true, within: undefined, run: () => {}, ...over });
const mounted = { current: {} as HTMLElement };

describe("the shortcuts sheet", () => {
  it("lists Ask's keys while the panel is open, without hiding the page's own Esc", () => {
    const entries = [
      entry({ keys: "mod+j", label: "Open or close Ask", group: "Everywhere", layer: "global" }),
      entry({ keys: "mod+shift+j", label: "Ask at full size, or back to the panel", group: "Everywhere", layer: "global" }),
      entry({ keys: "escape", label: "Leave editing", group: "Draft › Answers", layer: "page" }),
      entry({ keys: "escape", label: "Stop the answer", group: "Ask", layer: "ask", within: mounted }),
    ];
    expect(liveGroups(entries)).toEqual([
      { title: "Draft › Answers", keys: [["Esc", "Leave editing"]] },
      { title: "Ask", keys: [["Esc", "Stop the answer"]] },
      { title: "Everywhere", keys: [["⌘J", "Open or close Ask"], ["⌘⇧J", "Ask at full size, or back to the panel"]] },
    ]);
  });

  it("leaves Ask's keys out while the panel isn't on the page", () => {
    const entries = [entry({ keys: "escape", label: "Stop the answer", group: "Ask", layer: "ask", within: { current: null } })];
    expect(liveGroups(entries)).toEqual([]);
  });
});
