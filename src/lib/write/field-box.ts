/**
 * D-563. One field box under the answer on Draft: what it holds, what it saved last, and what its "changed this" line
 * says. Blur-save holds for these short values only on Design's terms: a save only when the value changed, the save's
 * state in place on the line, the words kept in the box when a save fails, Enter saves a one-line value, Escape puts
 * back the last saved words. No React here, so the rules are tested by calling them; the box renders `state`.
 */

/** "saving" lasts until the page shows the version the save wrote, so the line goes straight to who changed it. */
export type FieldStatus = "idle" | "saving" | "failed";

export interface FieldBoxState {
  text: string;
  /** The value saved last, trimmed: leaving the box with these words saves nothing. */
  saved: string;
  status: FieldStatus;
}

/** What the box asks its page to do: save `value` over `before`. Resolves to the version written, or null when it did not save. */
export type SaveField = (value: string, before: string, o: { undo: boolean }) => Promise<number | null>;

/** The line's words while a save is on its way, and when it did not land. */
export const FIELD_SAVING = "Saving…";
export const FIELD_NOT_SAVED = "Not saved. Try again";

/** Who changed a box since the save an Undo would take back: the person at the box, or someone else whose save arrived. */
export type ChangedBy = "you" | "someone else";

/** Undo's refusal, in one line that says why and that nothing more is needed: the buyer's header, and who changed it. */
export const changedSince = (label: string, name: string) => `“${label}” was changed since by ${name} and stays.`;

export class FieldBox {
  state: FieldBoxState;
  /** The value the page showed last, so a value saved elsewhere replaces the box only when nobody is typing in it. */
  private shown: string;
  /** The version a save wrote, which the page has not shown yet. */
  private waiting: number | null = null;
  /** The newest version the page has shown. */
  private seen = 0;
  /** Who made the value saved now: this box, or another person's save that arrived with a refresh. */
  private savedBy: ChangedBy = "you";
  private listeners = new Set<() => void>();

  /** The page's save, which a component sets again as its props change (`connect`). */
  private save: SaveField;

  constructor(value: string, save: SaveField = async () => null) {
    this.save = save;
    this.state = { text: value, saved: value, status: "idle" };
    this.shown = value;
  }

  connect(save: SaveField) {
    this.save = save;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = () => this.state;

  private set(next: Partial<FieldBoxState>) {
    this.state = { ...this.state, ...next };
    for (const fn of this.listeners) fn();
  }

  type(text: string) {
    this.set({ text });
  }

  /** Words typed and not saved, or a save not landed: leaving the page now could lose them. */
  get unsaved(): boolean {
    return this.state.status !== "idle" || this.state.text.trim() !== this.state.saved;
  }

  /**
   * Leaving the box (blur, Enter, the page going away): saves the words when they changed, and nothing else.
   * Resolves once the save is done or failed.
   */
  async leave(o: { undo?: boolean } = {}): Promise<void> {
    const value = this.state.text.trim();
    const before = this.state.saved;
    if (value === before && this.state.status !== "failed") return;
    if (value === before) return this.set({ status: "idle" });
    this.savedBy = "you";
    this.set({ saved: value, status: "saving" });
    const version = await this.save(value, before, { undo: !!o.undo }).catch(() => null);
    // A later save from this box has taken over the line.
    if (this.state.saved !== value) return;
    if (version === null) {
      // The words stay in the box; the last saved value is the one before, so leaving or Try again saves them again.
      this.set({ saved: before, status: "failed" });
      return;
    }
    if (version > this.seen) this.waiting = version;
    else this.set({ status: "idle" });
  }

  /** Try again on the line. */
  retry(): Promise<void> {
    return this.leave();
  }

  /** A key in the box. True when the box used it: Enter saves a one-line value, Escape puts back the last saved words. */
  key(e: { key: string; shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean }): boolean {
    if (e.isComposing) return false;
    if (e.key === "Escape") {
      if (this.state.text === this.state.saved) return false;
      this.set({ text: this.state.saved });
      return true;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !this.state.text.includes("\n")) {
      void this.leave();
      return true;
    }
    return false;
  }

  /**
   * Undo on a save's toast: puts `before` back in the box and saves it, only while the box still holds what that save
   * wrote. A value typed or saved since stays, and the answer names who changed it.
   */
  undo(value: string, before: string): { ok: true } | { ok: false; by: ChangedBy } {
    if (this.state.text.trim() !== this.state.saved) return { ok: false, by: "you" };
    if (this.state.saved !== value) return { ok: false, by: this.savedBy };
    this.set({ text: before });
    void this.leave({ undo: true });
    return { ok: true };
  }

  /** The page's newest value and version, after a refresh: someone else's save replaces the box unless the person is typing in it. */
  arrived(value: string, version: number) {
    this.seen = Math.max(this.seen, version);
    if (value !== this.shown) {
      const typing = this.state.text !== this.shown;
      this.shown = value;
      // The last write wins: theirs is what is saved now.
      if (this.state.status !== "saving" && value !== this.state.saved) {
        this.savedBy = "someone else";
        this.set({ saved: value, ...(typing ? {} : { text: value }) });
      }
    }
    if (this.waiting !== null && version >= this.waiting) {
      this.waiting = null;
      if (this.state.status === "saving") this.set({ status: "idle" });
    }
  }
}
