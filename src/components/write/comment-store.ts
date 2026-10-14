"use client";

import { useSyncExternalStore } from "react";

/**
 * D-204: the one open comment form and the one lit thread on a page, shared by the selection bar,
 * the marked words and the margin, so the bar can open a form in the margin beside its words.
 */

/** Where the form is open: which answer, which version's words, and the words. An empty quote is the whole answer. */
export interface CommentDraft {
  requirementId: string;
  responseItemId: string | null;
  quote: string;
}

/** The one open form and the one lit thread, shared by the bar, the marks and the margin. */
class CommentStore {
  draft: CommentDraft | null = null;
  selected: string | null = null;
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private changed() {
    for (const fn of this.listeners) fn();
  }
  open(draft: CommentDraft) {
    this.draft = draft;
    this.selected = null;
    this.changed();
  }
  close() {
    this.draft = null;
    this.changed();
  }
  select(thread: string | null) {
    this.selected = this.selected === thread ? null : thread;
    this.changed();
  }
}

const store = new CommentStore();

export const openCommentForm = (draft: CommentDraft) => store.open(draft);
export const closeCommentForm = () => store.close();
export const selectThread = (thread: string | null) => store.select(thread);
export const useCommentDraft = () => useSyncExternalStore(store.subscribe, () => store.draft, () => null);
export const useSelectedThread = () => useSyncExternalStore(store.subscribe, () => store.selected, () => null);

