import { describe, expect, it } from "vitest";
import { SHEET_MARK_ACTIONS } from "@/lib/export/sheet-mark-actions";
import { cardUndoLine } from "./card-undo-line";

describe("a waiting card's line about what stays", () => {
  it("says Cannot be undone on an always-human card, and the act's own words when a person can change it on its page", () => {
    expect(cardUndoLine({ person: [], lasting: null, changeable: null })).toBe("Cannot be undone. Stays when you undo this turn.");
    expect(cardUndoLine({ person: [], lasting: null, changeable: SHEET_MARK_ACTIONS.sheet_mark.changeable })).toBe("You can change this mark on the row. Stays when you undo this turn.");
    expect(cardUndoLine({ person: null, lasting: "It stays.", changeable: null })).toBe("Cannot be undone. It stays.");
    expect(cardUndoLine({ person: null, lasting: null, changeable: null })).toBeNull();
  });
});
