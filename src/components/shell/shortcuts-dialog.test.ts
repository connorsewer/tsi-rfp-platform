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

  // R8: Conversations opens by a chord in the panel, not ⌘⇧O (the browsers' bookmarks and library).
  it("lists the chord that opens your conversations while Ask is open", () => {
    const entries = [entry({ keys: "g c", label: "Your conversations", group: "Ask", layer: "ask", within: mounted })];
    expect(liveGroups(entries)).toEqual([{ title: "Ask", keys: [["G then C", "Your conversations"]] }]);
  });

  it("leaves Ask's keys out while the panel isn't on the page", () => {
    const entries = [entry({ keys: "escape", label: "Stop the answer", group: "Ask", layer: "ask", within: { current: null } })];
    expect(liveGroups(entries)).toEqual([]);
  });

  // Design audit B10: `]` pairs with the rail's `[` and reaches the dock in one press.
  it("lists the key into the dock beside the rail's", () => {
    const entries = [
      entry({ keys: "[", label: "Collapse or expand the rail", group: "Everywhere", layer: "global" }),
      entry({ keys: "]", label: "Move into the panel on the right, or back to the page", group: "Everywhere", layer: "global" }),
    ];
    expect(liveGroups(entries)).toEqual([
      { title: "Everywhere", keys: [["[", "Collapse or expand the rail"], ["]", "Move into the panel on the right, or back to the page"]] },
    ]);
  });
});
