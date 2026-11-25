"use client";

import { useId, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { FORMAT_FONTS, type DocumentFormat, type FormatFont } from "@/lib/export/format/format";

/** What the page sends: a font or size, or `reset` to put the template's back first. */
export type FormatChange = { font?: FormatFont | null; size_pt?: number | null; reset?: boolean; line_spacing?: number | null; margins_in?: DocumentFormat["margins_in"]; size_scope?: DocumentFormat["size_scope"] };
type SetFormat = (rfp_id: string, change: FormatChange) => Promise<{ ok: boolean; message: string }>;

const TEMPLATE = "template";
const SIZES = [9, 10, 10.5, 11, 11.5, 12, 13, 14];

/** The whole format as a change, so Undo can put it back exactly. */
const whole = (f: DocumentFormat): FormatChange => ({ reset: true, font: f.font, size_pt: f.size_pt, size_scope: f.size_scope, line_spacing: f.line_spacing, margins_in: f.margins_in });

/**
 * D-575. The font and smallest text size the RFP's Word files print in, on Draft › Proposal's
 * "Template and look". Each choice saves at once; the toast's Undo puts the format before it back.
 * Line spacing and margins are set through Ask until a page needs them.
 */
export function DocumentFormatChoice({ rfpId, format, set }: { rfpId: string; format: DocumentFormat; set?: SetFormat }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const ids = { font: useId(), size: useId() };

  const save = (change: FormatChange) =>
    start(async () => {
      if (!set || pending) return;
      const before = whole(format);
      const r = await set(rfpId, change);
      if (!r.ok) return void toast.error(r.message);
      toast(r.message, {
        duration: 10_000,
        action: {
          label: "Undo",
          onClick: () =>
            void set(rfpId, before).then((u) => {
              if (!u.ok) toast.error(u.message);
              router.refresh();
            }),
        },
      });
      router.refresh();
    });

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.font} className="text-table">
          Font
        </label>
        <ChoiceSelect
          id={ids.font}
          value={format.font ?? TEMPLATE}
          onValueChange={(v) => save(v === TEMPLATE ? { ...whole(format), font: null } : { font: v as FormatFont })}
          options={[{ value: TEMPLATE, label: "Poppins (template)" }, ...FORMAT_FONTS.map((f) => ({ value: f, label: <span style={{ fontFamily: f }}>{f}</span> }))]}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.size} className="text-table">
          Smallest text size
        </label>
        <ChoiceSelect
          id={ids.size}
          value={format.size_pt === null ? TEMPLATE : String(format.size_pt)}
          onValueChange={(v) => save(v === TEMPLATE ? { ...whole(format), size_pt: null } : { size_pt: Number(v) })}
          options={[{ value: TEMPLATE, label: "Template sizes" }, ...SIZES.map((n) => ({ value: String(n), label: `At least ${n} pt` }))]}
        />
      </div>
    </>
  );
}
