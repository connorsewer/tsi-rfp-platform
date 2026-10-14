/**
 * R9 (DESIGN.md Ask, "Full size is a workspace, not a page"). How Ask at full size lays out, from
 * the width of the content area: everything right of the rail, under the top bar.
 *
 * - "three": your conversations, the answer column and the canvas (the live page, or a block
 *   opened wide). Only when all three fit: 264 + 684 + 480 = 1,428 content px.
 * - "two": your conversations and the answer column over the whole content area; the page waits,
 *   inert, behind it, as full size always did.
 * - "one": the sheet. Below the 1,280 px viewport the shell has no dock, only a sheet
 *   (app-shell.tsx `roomy`), and the sheet holds the column alone.
 *
 * Content px to viewport: the rail is 216 px open and 52 px collapsed (rail.tsx), and the work panel
 * takes 10 px more for its inset and borders (D-206), so "three" starts at a 1,654 px viewport with the
 * rail open and 1,490 px with it collapsed. "two" covers the roomy viewports below that, from 1,280
 * (1,054 or 1,218 content px).
 */

export type Workspace = "one" | "two" | "three";

export const CONVERSATIONS_PX = 264;
/** The answer column: 620 px of words and its gutters. */
export const COLUMN_PX = 684;
/** The least the canvas takes: the page panel's own minimum. */
export const CANVAS_MIN_PX = 480;
/** The dock's width in "three": conversations and the column. */
export const WORKSPACE_DOCK_PX = CONVERSATIONS_PX + COLUMN_PX;
export const THREE_FROM_PX = WORKSPACE_DOCK_PX + CANVAS_MIN_PX;

/**
 * The layout for this content width. `contentPx` is null before the shell has measured (the server
 * render and the first client render): that is "two", so the first client render matches the
 * server's, and a wide screen settles to "three" once measured.
 */
export function workspaceAt(roomy: boolean, contentPx: number | null): Workspace {
  if (!roomy) return "one";
  return contentPx !== null && contentPx >= THREE_FROM_PX ? "three" : "two";
}
