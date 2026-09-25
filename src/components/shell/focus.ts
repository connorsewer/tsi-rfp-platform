/**
 * docs/ui/interaction.md, Focus. After an act moves the page on, focus lands on what's next
 * once the page has it, never on <body>. Polls briefly because the next item arrives with the
 * server render; gives up quietly after `timeout`.
 */
export function focusWhenReady(find: () => HTMLElement | null | undefined, { ready = () => true, timeout = 3_000 }: { ready?: () => boolean; timeout?: number } = {}) {
  const started = Date.now();
  const tick = () => {
    const el = ready() ? find() : null;
    if (el) return el.focus({ preventScroll: false });
    if (Date.now() - started < timeout) setTimeout(tick, 60);
  };
  setTimeout(tick, 60);
}

/** Focus rule 3: when a row leaves a list, the row after it, else the one before, else `fallback`. */
export function focusNeighbour(rows: HTMLElement[], leaving: HTMLElement, fallback?: HTMLElement | null) {
  const at = rows.indexOf(leaving);
  const next = rows[at + 1] ?? rows[at - 1] ?? fallback;
  // A heading or empty state takes focus from script only.
  if (next && next.tabIndex < 0 && !next.hasAttribute("tabindex")) next.setAttribute("tabindex", "-1");
  next?.focus();
}
