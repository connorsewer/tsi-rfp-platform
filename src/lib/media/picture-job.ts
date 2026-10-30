import { eq } from "drizzle-orm";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import type { Db } from "@/lib/domain/db";
import { exhibit_versions, jobs } from "@/lib/domain/schema";
import { versionBytes } from "@/lib/exhibits/store";
import { hasDisplayCopy } from "./display";
import { readPicture } from "./picture-read";
import { pictureReadOn, readOf } from "./reads";

/**
 * D-234. A new picture on an exhibit is read in the background, never inside the step that added
 * it: one at a time (`limit`), quiet in the job tray. The read is the picture's, by sha256, so a
 * version whose bytes were read before queues nothing.
 */
export const PICTURE_READ_KIND = "picture_read";

/** Queues the read of an exhibit version's picture: nothing when reading is off, it isn't a PNG or JPEG, or its bytes were read before. */
export function queuePictureRead(db: Db, v: { version_id: string; mime: string; sha256: string; name: string }, rfp_id: string) {
  if (!pictureReadOn() || !hasDisplayCopy(v.mime) || readOf(db, v.sha256)) return null;
  return enqueue(db, { kind: PICTURE_READ_KIND, rfp_id, correlation_id: v.version_id, progress_message: `Reading ${v.name}`, payload: { version_id: v.version_id } });
}

defineJobKind(PICTURE_READ_KIND, {
  limit: 1,
  run: async ({ db, gateway, job }) => {
    const version_id = (job.payload as { version_id?: string }).version_id;
    const v = version_id ? db.select().from(exhibit_versions).where(eq(exhibit_versions.version_id, version_id)).get() : undefined;
    if (!v) throw new Error("The picture's version is gone.");
    const bytes = versionBytes(v);
    if (!bytes) throw new Error("The picture's file is missing.");
    const r = await readPicture(db, gateway, { sha256: v.sha256, bytes, mime: v.mime, name: v.name, rfp_id: job.rfp_id, spend_owner: v.added_by });
    // The tray line names the file; a failed read says the picture itself is fine (Design, #673).
    const message = r.status === "read" || r.status === "already" ? `Read ${v.name}.` : `Could not read ${v.name}. The picture is saved and still works.`;
    db.update(jobs).set({ status: "succeeded", progress: 1, progress_message: message, result: { message, status: r.status, ...(r.message ? { reason: r.message } : {}) }, finished_at: new Date().toISOString() }).where(eq(jobs.job_id, job.job_id)).run();
  },
});
