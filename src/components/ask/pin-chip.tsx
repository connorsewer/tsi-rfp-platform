"use client";

import Link from "next/link";
import { useQueryState } from "nuqs";
import { useEffect, useState } from "react";
import { useZone } from "@/components/shell/zone";
import { OutsideWords } from "@/components/tsi/outside-words";
import { PreviewCard, PreviewCardContent, PreviewCardTrigger } from "@/components/ui/preview-card";
import type { ItemPreview, PreviewField } from "@/lib/ask/item-preview";
import { ITEM_PAGE, itemPath, LANDS_ON_ROW } from "@/lib/ask/item-path";
import { plannedDay } from "@/lib/format/date";
import { formatDeadline } from "@/lib/rfp/dates";
import { keepAsk } from "./answer";
import { WHOSE } from "./card-wording";
import { landAfter } from "./land";
import type { Pin } from "./open-ask";
import { KIND_WORD } from "./tray";

/**
 * R2 touch (section 3b): a tray chip's name is a link to its record, and pointing at it or focusing
 * it previews the record, read on the server as the person through the record's own view
 * (`GET /api/ask/item`). The link keeps the chip's ink and underlines on hover and focus (C4); Ask
 * stays open across the move and the record's row lands when its page has one. The card has no
 * controls and no motion but its entrance; while it reads it says so in one still line (C5).
 */
export function PinLink({ pin }: { pin: Pin }) {
  const [ask] = useQueryState("ask");
  const path = itemPath(pin);
  const shown = `${KIND_WORD[pin.kind]} · ${pin.label}`;
  return (
    <PreviewCard>
      <PreviewCardTrigger
        render={
          <Link
            href={keepAsk(path, ask)}
            onClick={() => LANDS_ON_ROW.has(pin.kind) && landAfter(path, pin.id)}
            aria-label={`${shown}. Opens on ${ITEM_PAGE[pin.kind]}`}
            className="rounded-xs underline-offset-2 hover:underline focus-visible:underline focus-visible:focus-ring"
          />
        }
      >
        <span className="text-tertiary">{KIND_WORD[pin.kind]} · </span>
        {pin.label}
      </PreviewCardTrigger>
      <PreviewCardContent side="top" align="start">
        <PinPreview pin={pin} />
      </PreviewCardContent>
    </PreviewCard>
  );
}

/** A preview is read again after a minute; until then each chip's card opens at once on its first read. */
const KEEP_MS = 60_000;
const read = new Map<string, { at: number; got: Promise<ItemPreview | null> }>();

function previewOf(pin: Pick<Pin, "kind" | "id" | "rfp_id">): Promise<ItemPreview | null> {
  const key = `${pin.kind}:${pin.id}:${pin.rfp_id ?? ""}`;
  const kept = read.get(key);
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.got;
  const query = new URLSearchParams({ kind: pin.kind, id: pin.id, ...(pin.rfp_id ? { rfp_id: pin.rfp_id } : {}) });
  const got = fetch(`/api/ask/item?${query}`, { cache: "no-store" })
    .then(async (res) => (res.ok ? ((await res.json()) as { preview: ItemPreview }).preview : null))
    .catch(() => null);
  read.set(key, { at: Date.now(), got });
  // A failed read is tried again next time.
  void got.then((p) => p === null && read.delete(key));
  return got;
}

/** What a pinned record's card says: drawn only while the card is open. */
function PinPreview({ pin }: { pin: Pin }) {
  const zone = useZone();
  const [preview, setPreview] = useState<ItemPreview | null | undefined>(undefined);
  const { kind, id, rfp_id } = pin;
  useEffect(() => {
    let live = true;
    void previewOf({ kind, id, rfp_id }).then((p) => live && setPreview(p));
    return () => {
      live = false;
    };
  }, [kind, id, rfp_id]);
  if (preview === undefined) return <p className="text-meta text-tertiary">Reading…</p>;
  if (preview === null) return <p className="text-meta text-muted-foreground">This record can&rsquo;t be read just now.</p>;
  if (!preview.found) return <p className="text-meta text-muted-foreground">{preview.says}</p>;
  const value = (f: PreviewField) => ("text" in f ? f.text : "day" in f ? plannedDay(f.day, zone) : formatDeadline(f.deadline, f.zone));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-col">
        <p className="font-semibold text-pretty break-words">{preview.label}</p>
        <p className="line-clamp-2 text-meta text-pretty break-words text-tertiary">{preview.page}</p>
      </div>
      {preview.words &&
        (preview.words.outside ? (
          // C2: buyer's words carry the outside mark, set in the reading face inside it.
          <OutsideWords from={WHOSE[preview.words.outside] ?? "outside TSI's"}>
            <span className="font-reading break-words">{preview.words.text}</span>
          </OutsideWords>
        ) : (
          <blockquote className="border-l-2 border-border pl-2.5 text-pretty break-words text-muted-foreground">{preview.words.text}</blockquote>
        ))}
      {preview.fields.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-meta">
          {preview.fields.map((f) => (
            <div key={f.label} className="contents">
              <dt className="text-tertiary">{f.label}</dt>
              <dd className="min-w-0 truncate tabular-nums">{value(f)}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
