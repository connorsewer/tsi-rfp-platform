import { me } from "./me";

/**
 * DESIGN.md "Don't render a control for an act the viewer can't take" (design C1). Whether a page
 * shows the controls every writer may use: a writer's and a super admin's, not a viewer's. With
 * sign-in off the demo actor is a super admin, so it is always true there. A read for pages only;
 * every act still asks `writer()` or `acting()`, which refuse a viewer whatever the page showed.
 */
export async function seesWriterEdits(): Promise<boolean> {
  return (await me()).role !== "viewer";
}
