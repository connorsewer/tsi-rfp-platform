"use client";

import { useId, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { RFX_TYPE_OPTIONS, rfxTypeLabel, solicitationWord } from "@/lib/rfp/rfx-type";

type SetType = (rfp_id: string, rfx_type: string) => Promise<{ ok: boolean; message: string; undo_id?: string }>;
type UndoType = (rfp_id: string, undo_id: string) => Promise<{ ok: boolean; message: string }>;

/**
 * D-583. The RFP's type on Draft › Proposal's Cover, beside the number it names ("CSP No."). The one
 * type the RFP's details keep: a choice saves it at once through the same act, and the toast's Undo
 * puts the type before it back. Without `set` (a closed RFP, or someone who cannot edit) it is words.
 */
export function RfxTypeChoice({ rfpId, value, set, undo }: { rfpId: string; value: string | null; set?: SetType; undo?: UndoType }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const id = useId();

  const save = (next: string) =>
    start(async () => {
      if (!set || pending || next === value) return;
      const r = await set(rfpId, next);
      if (!r.ok) return void toast.error(r.message);
      const word = solicitationWord(next);
      const undoId = r.undo_id;
      toast(`Type set to ${rfxTypeLabel(next) ?? word}. The cover now says “${word} No.”`, {
        duration: 10_000,
        ...(undo && undoId
          ? {
              action: {
                label: "Undo",
                onClick: () =>
                  void undo(rfpId, undoId).then((u) => {
                    if (!u.ok) toast.error(u.message);
                    router.refresh();
                  }),
              },
            }
          : {}),
      });
      router.refresh();
    });

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={set ? id : undefined} className="text-table">
        Type
      </label>
      {set ? (
        <ChoiceSelect id={id} value={value ?? "rfp"} onValueChange={save} options={value ? RFX_TYPE_OPTIONS : RFX_TYPE_OPTIONS.map((o) => (o.value === "rfp" ? { ...o, label: `${o.label} (default)` } : o))} />
      ) : (
        <p className="flex h-8 items-center text-table">{rfxTypeLabel(value) ?? "RFP"}</p>
      )}
    </div>
  );
}
