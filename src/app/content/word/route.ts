import { getDb } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";
import { docxResponse } from "@/lib/export/download";
import { libraryWorkingCopy } from "@/lib/export/word";
import { WORD_MAX } from "@/lib/library/bulk-choices";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

export const dynamic = "force-dynamic";


/**
 * D-045. The picked library entries as one Word working copy (the same tagged copy one entry
 * downloads), posted as a form so a long selection fits. Edit in Word, then Upload from Word.
 */
export async function POST(request: Request) {
  const form = await request.formData();
  const ids = [...new Set(String(form.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean))];
  if (!ids.length) return new Response("Pick the entries to download.", { status: 400 });
  if (ids.length > WORD_MAX) return new Response(`One Word copy holds up to ${WORD_MAX} entries.`, { status: 400 });
  const db = getDb();
  try {
    const copy = await libraryWorkingCopy(db, ids);
    db.insert(workflow_events)
      .values({
        correlation_id: `library-word-${Date.now()}`,
        event_type: "export.word_downloaded",
        actor_type: "user",
        actor_id: DEMO_ACTOR_ID,
        related_object_type: "content_item",
        related_object_id: null,
        metadata: { copy: "working", file_name: copy.file_name, count: copy.count, content_item_ids: ids },
      })
      .run();
    return docxResponse(copy.buffer, copy.file_name);
  } catch (err) {
    return new Response((err as Error).message, { status: 400 });
  }
}
