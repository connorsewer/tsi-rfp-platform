import { getDb } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";
import { docxResponse } from "@/lib/export/download";
import { libraryWorkingCopy } from "@/lib/export/word";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

export const dynamic = "force-dynamic";

/** One library entry as a Word working copy, tagged so an edited copy can come back through the Library. */
export async function GET(_request: Request, ctx: RouteContext<"/content/[id]/word">) {
  const { id } = await ctx.params;
  const db = getDb();
  try {
    const copy = await libraryWorkingCopy(db, [id]);
    db.insert(workflow_events)
      .values({
        correlation_id: `content-edit-${id}`,
        event_type: "export.word_downloaded",
        actor_type: "user",
        actor_id: DEMO_ACTOR_ID,
        related_object_type: "content_item",
        related_object_id: id,
        metadata: { copy: "working", file_name: copy.file_name },
      })
      .run();
    return docxResponse(copy.buffer, copy.file_name);
  } catch (err) {
    return new Response((err as Error).message, { status: 404 });
  }
}
