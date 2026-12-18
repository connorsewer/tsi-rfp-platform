/**
 * The shape of what `/api/evidence` sends, as a number the server stamps on every answer and the panel
 * checks before it shows one. A tab left open across a deploy can hold evidence read under the build
 * before (in the panel's memory), and the new build's panel reads fields the old one never sent: on
 * 2026-11-25 a fact read before D-574 had `delete_refused`, not `delete`, and the fact pane fell to the
 * error screen. 4: D-547 adds a fact's `companies`; 5: D-579 adds `no_source`; 6: D-602 adds a certification fact's `standard` and `sets`; 7: D-637 adds a fact's `section`. Evidence whose shape is not this one is read again, never shown.
 *
 * Raise it whenever an Evidence field is renamed, removed or changes type, including the fields the
 * route adds after loading (a fact's `can_edit`). load.test.ts holds the fact shape's field names and
 * route.test.ts the route's, and they fail until it is raised.
 */
export const EVIDENCE_SHAPE = 7;

/** Whether evidence came from a server that sends the shape this code reads. Anything not stamped with it does not. */
export function fitsShape(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as { shape?: unknown }).shape === EVIDENCE_SHAPE;
}
