/**
 * R4b (DESIGN.md Ask, "Something true within half a second"). A turn's first step is the page the
 * person is on, read as them before the model runs (turn.ts `readFirst`). Its part is `page_read`'s
 * own and carries this mark, which is never sent to the model: the panel names that page until the
 * model's first step shows, and the evals read that Ask didn't choose it.
 */
export const APP_READ = { by: "app" } as const;

/** Whether a tool part is the app's own first read of the page, not a call the model made. */
export const isAppRead = (part: object): boolean => (part as { toolMetadata?: { by?: unknown } }).toolMetadata?.by === APP_READ.by;
