"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { HIT_Y } from "@/components/ui/hit-area";
import { FORMAT_FONTS, formatLine, type DocumentFormat, type FormatFont } from "@/lib/export/format/format";

/** What the page sends: a font or size, or `reset` to put the template's back first. */
export type FormatChange = { font?: FormatFont | null; size_pt?: number | null; reset?: boolean; line_spacing?: number | null; margins_in?: DocumentFormat["margins_in"]; size_scope?: DocumentFormat["size_scope"] };
type SetFormat = (rfp_id: string, change: FormatChange) => Promise<{ ok: boolean; message: string; batch?: string }>;
type UndoFormat = (rfp_id: string, batch: string) => Promise<{ ok: boolean; message: string }>;

/** D-575 PR C. The RFP passages Signet set the format from, whole, with where each is. */
export type FormatFromRfp = { passages: { passage_id: string; text: string; where: string }[]; unsure: boolean };

const TEMPLATE = "template";
const SIZES = [9, 10, 10.5, 11, 11.5, 12, 13, 14];

/** The whole format as a change, so a reset keeps what it does not name. */
const whole = (f: DocumentFormat): FormatChange => ({ reset: true, font: f.font, size_pt: f.size_pt, size_scope: f.size_scope, line_spacing: f.line_spacing, margins_in: f.margins_in });

/**
 * D-575. The font and smallest text size the RFP's Word files print in, on Draft › Proposal's
 * "Template and look". Each choice saves at once; the toast's Undo takes that change back, so the
 * format before it stands again (Signet's, with its line, when Signet set it). Line spacing and
 * margins are set through Ask until a page needs them.
 */
export function DocumentFormatChoice({ rfpId, format, set, undo, fromRfp }: { rfpId: string; format: DocumentFormat; set?: SetFormat; undo?: UndoFormat; fromRfp?: FormatFromRfp | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const ids = { font: useId(), size: useId(), passage: useId() };
  const [shown, setShown] = useState(false);

  const save = (change: FormatChange) =>
    start(async () => {
      if (!set || pending) return;
      const r = await set(rfpId, change);
      if (!r.ok) return void toast.error(r.message);
      const batch = r.batch;
      toast(r.message, {
        duration: 10_000,
        ...(undo && batch
          ? {
              action: {
                label: "Undo",
                onClick: () =>
                  void undo(rfpId, batch).then((u) => {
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
          options={[{ value: TEMPLATE, label: "As the template sets it" }, ...SIZES.map((n) => ({ value: String(n), label: `At least ${n} pt` }))]}
        />
      </div>
      {/* D-581: one line under the two choices. When the RFP set the format it says so; else it says the choices reach past
          the proposal and save as they change, unlike the form around them. */}
      {!fromRfp && <p className="text-meta text-pretty text-muted-foreground">Used in every Word file Signet makes for this RFP, and saved at once.</p>}
      {fromRfp && (
        <div className="flex flex-col gap-1.5 text-meta text-muted-foreground">
          <p>
            Signet set this from the RFP: {formatLine(format)}.{fromRfp.unsure && " The RFP names more than one. Check this."}{" "}
            {fromRfp.passages.length > 0 && (
              <button type="button" className={`${LINK_INLINE} ${HIT_Y}`} aria-expanded={shown} aria-controls={ids.passage} onClick={() => setShown((v) => !v)}>
                {shown ? "Hide the passage" : fromRfp.passages.length > 1 ? "Show the passages" : "Show the passage"}
              </button>
            )}
          </p>
          {shown && (
            <div id={ids.passage} className="flex flex-col gap-2">
              {fromRfp.passages.map((p) => (
                <blockquote key={p.passage_id} className="border-l-2 border-border-strong pl-3 whitespace-pre-wrap text-foreground">
                  {p.text}
                  <span className="mt-0.5 block text-muted-foreground">{p.where}</span>
                </blockquote>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}
