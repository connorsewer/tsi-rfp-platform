"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { deleteFactAction, setCertificationAction, undoFactDeleteAction } from "@/app/content/facts/actions";
import { withAdmin } from "@/components/shell/admin-prompt";
import { useUndo } from "@/components/shell/undo";
import { useZone } from "@/components/shell/zone";
import { clearEvidenceCache } from "@/components/evidence/evidence-cache";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { monthDayYear } from "@/lib/format/date";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { CertificationForm, type StandardChoice } from "./certification-form";

/** D-553: "Add a certification", a quiet link at the Certifications heading (the standards with no fact yet). */
export function AddCertification({ standards }: { standards: StandardChoice[] }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();
  const { offer } = useUndo();
  if (standards.length === 0) return null;
  return (
    <>
      <button type="button" className={cn(LINK_ALONE, "text-table")} onClick={() => setOpen(true)}>
        Add a certification
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add a certification</DialogTitle>
          </DialogHeader>
          {open && (
            <CertificationForm
              current={null}
              standards={standards}
              pending={pending}
              onCancel={() => setOpen(false)}
              onSave={(v) =>
                start(async () => {
                  const r = await withAdmin(() => setCertificationAction(v))();
                  if (!r.ok) return void toast.error(r.message);
                  const added = r.fact_id;
                  // Undo anywhere: a first add has no earlier value, so its Undo is the delete, which keeps its own Put back.
                  if (added)
                    offer({
                      message: r.message,
                      undo: async () => {
                        const u = await withAdmin(() => deleteFactAction(added))();
                        clearEvidenceCache();
                        router.refresh();
                        return u;
                      },
                    });
                  else toast(r.message);
                  setOpen(false);
                  clearEvidenceCache();
                  router.refresh();
                })
              }
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * D-553, Design MUST 5: a deleted certification stays one press from coming back after its toast has
 * gone, under the group's rows.
 */
export function DeletedCertifications({ deleted }: { deleted: Array<{ batch: string; name: string; at: string; by: string }> }) {
  const zone = useZone();
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <ul aria-label="Deleted certifications" className="flex flex-col gap-1 text-meta text-muted-foreground">
      {deleted.map((d) => (
        <li key={d.batch}>
          {d.name} was deleted by {actorName(d.by)}, {monthDayYear(d.at, zone)}.{" "}
          <button
            type="button"
            disabled={pending}
            className={cn(LINK_ALONE, "disabled:opacity-60")}
            onClick={() =>
              start(async () => {
                const r = await withAdmin(() => undoFactDeleteAction(d.batch))();
                if (!r.ok) return void toast.error(r.message);
                toast(r.message);
                clearEvidenceCache();
                router.refresh();
              })
            }
          >
            Put back
          </button>
        </li>
      ))}
    </ul>
  );
}
