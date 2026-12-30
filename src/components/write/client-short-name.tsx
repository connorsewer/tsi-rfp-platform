"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { UNDO_TOAST_MS } from "@/components/shell/undo";
import { FormError } from "@/components/tsi/form-error";
import { Optional } from "@/components/tsi/form-field";
import { Input } from "@/components/ui/input";
import { FieldBox, type SaveField } from "@/lib/write/field-box";

type SetName = (rfp_id: string, client_short_name: string) => Promise<{ ok: boolean; message: string; undo_id?: string }>;
type UndoName = (rfp_id: string, undo_id: string) => Promise<{ ok: boolean; message: string }>;

const OFFLINE = "That did not save. Check the connection and try again.";

/**
 * D-659. The client's short name on Draft › Proposal's Cover, the same value the RFP's details keep. It saves when the
 * person leaves the field, by the rules of `FieldBox` (D-563), and the toast's Undo takes the save back. Without `set`
 * (a closed RFP, or someone who cannot edit) it is words, and nothing while there is no short name.
 */
export function ClientShortName({ rfpId, value, set, undo }: { rfpId: string; value: string; set?: SetName; undo?: UndoName }) {
  const router = useRouter();
  const id = useId();
  const [box] = useState(() => new FieldBox(value));
  const s = useSyncExternalStore(box.subscribe, box.get, box.get);
  const [refused, setRefused] = useState<string | null>(null);
  const here = useRef(true);

  const save: SaveField = async (name, before) => {
    if (!set) return null;
    const r = await set(rfpId, name).catch(() => ({ ok: false, message: OFFLINE, undo_id: undefined }));
    if (!r.ok) {
      // Once the page is left there is no field to say it under.
      if (here.current) setRefused(r.message);
      else toast.error(r.message);
      return null;
    }
    const undoId = r.undo_id;
    toast(name ? `Short name saved. The proposal says “${name}” after the full name.` : "Short name removed", {
      duration: UNDO_TOAST_MS,
      ...(undo && undoId
        ? {
            action: {
              label: "Undo",
              onClick: () =>
                void undo(rfpId, undoId)
                  .catch(() => ({ ok: false, message: OFFLINE }))
                  .then((u) => {
                    if (u.ok) {
                      // Undo can come before the page has shown the save, so the box is told of both values.
                      box.arrived(name, 0);
                      box.arrived(before, 0);
                    } else toast.error(u.message);
                    router.refresh();
                  }),
            },
          }
        : {}),
    });
    router.refresh();
    // An RFP's details have no version: 0 tells the box that the save landed.
    return 0;
  };
  useEffect(() => box.connect(save));
  useEffect(() => box.arrived(value, 0), [box, value]);

  useEffect(() => {
    here.current = true;
    const unload = (e: BeforeUnloadEvent) => {
      if (box.unsaved) e.preventDefault();
    };
    window.addEventListener("beforeunload", unload);
    return () => {
      here.current = false;
      window.removeEventListener("beforeunload", unload);
      void box.leave();
    };
  }, [box]);

  if (!set)
    return value ? (
      <div className="flex flex-col gap-1.5">
        <p className="text-table">Short name</p>
        <p className="text-table text-pretty [overflow-wrap:anywhere]">{value}</p>
      </div>
    ) : null;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-table">
        Short name <Optional />
      </label>
      <Input
        id={id}
        value={s.text}
        placeholder="the City"
        autoComplete="off"
        className="placeholder:text-tertiary"
        aria-describedby={refused ? `${id}-refused ${id}-hint` : `${id}-hint`}
        aria-invalid={refused ? true : undefined}
        onChange={(e) => {
          setRefused(null);
          box.type(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setRefused(null);
          // Enter is this field's, never the page's Save, also when nothing changed.
          if (box.key({ key: e.key, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, isComposing: e.nativeEvent.isComposing })) e.preventDefault();
        }}
        onBlur={() => void box.leave()}
      />
      {refused && <FormError id={`${id}-refused`}>{refused}</FormError>}
      <p id={`${id}-hint`} className="text-meta text-pretty text-muted-foreground">
        As it reads in a sentence, such as “the City” or “FAU”.
      </p>
    </div>
  );
}
