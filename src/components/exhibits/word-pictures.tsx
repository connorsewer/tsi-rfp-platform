"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { decidePictureAction } from "@/app/rfps/[rfp_id]/exhibits/actions";
import { ChangesReview, type AcceptApprove, type Decide, type Place, type PlaceFact } from "@/components/export/changes-review";
import { Card } from "@/components/tsi/card";
import { Button } from "@/components/ui/button";
import { useCanWrite } from "@/components/shell/who-can";
import { exhibitFileUrl } from "@/lib/exhibits/read";
import type { ChangeRow } from "@/lib/export/changes-view";
import type { PictureView } from "@/lib/exhibits/word-pictures";

/**
 * D-233: Changes from Word with the pictures beside the words. Each picture that differs from an
 * answer's graphic is a row a person decides (a new version, a new graphic, or one taken out), and
 * the words' Accept all accepts them too.
 */

const TITLE: Record<PictureView["kind"], (p: PictureView) => string> = {
  new_version: (p) => `New version of ${p.exhibit?.name ?? "a picture"}`,
  new_graphic: () => "New picture in the answer",
  taken_out: (p) => `Picture taken out${p.exhibit ? `: ${p.exhibit.name}` : ""}`,
};

/** The two buttons each kind takes: Accept, and the one that leaves things as they are. */
const KEEP: Record<PictureView["kind"], (p: PictureView) => string> = {
  new_version: (p) => (p.exhibit ? `Keep version ${p.exhibit.n}` : "Keep it as it is"),
  new_graphic: () => "Leave out",
  taken_out: () => "Keep it",
};

const DECIDED: Record<PictureView["kind"], [string, string]> = {
  new_version: ["Accepted: the new version is in use everywhere the graphic is.", "Kept the version in use."],
  new_graphic: ["Accepted: it is on the RFP and in the answer.", "Left out."],
  taken_out: ["Accepted: taken out of the answer.", "Kept in the answer."],
};

export function WordChanges({
  rfpId,
  importId,
  pictures,
  rows,
  decide,
  place,
  placeFact,
  acceptApprove,
}: {
  rfpId: string;
  importId: string;
  pictures: PictureView[];
  rows: ChangeRow[];
  decide: Decide;
  acceptApprove?: AcceptApprove;
  place?: Place;
  placeFact?: PlaceFact;
}) {
  const router = useRouter();
  const canWrite = useCanWrite();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const open = pictures.filter((p) => p.decision === "pending");
  const titleOf = (p: PictureView) => `${p.label} · ${TITLE[p.kind](p)}`;

  const one = (p: PictureView, decision: "accepted" | "rejected") => {
    setBusy(`${p.picture_id}:${decision}`);
    start(async () => {
      const r = await decidePictureAction(rfpId, p.picture_id, decision);
      if (r.ok) toast(r.message);
      else toast.error(r.message);
      setBusy(null);
      router.refresh();
    });
  };

  const acceptAll = async () => {
    let accepted = 0;
    const refused: Array<{ change_id: string; title: string; why: string }> = [];
    for (const p of open) {
      const r = await decidePictureAction(rfpId, p.picture_id, "accepted");
      if (r.ok) accepted++;
      else refused.push({ change_id: p.picture_id, title: titleOf(p), why: r.message });
    }
    return { accepted, refused };
  };

  const fromFile = (p: PictureView) => `/rfps/${rfpId}/export/changes/${importId}/picture/${p.picture_id}`;

  return (
    <>
      {pictures.length > 0 && (
        <Card id="pictures-h" title="Pictures from the file" meta={open.length ? `${open.length} to decide` : "All decided"}>
          <ul className="divide-y divide-divider">
            {pictures.map((p) => (
              <li key={p.picture_id} className="flex flex-col gap-3 px-4 py-4 text-table">
                <p className="min-w-0 break-words">
                  <span className="font-medium">{TITLE[p.kind](p)}</span>
                  <span className="text-muted-foreground"> · {p.label}&rsquo;s answer</span>
                </p>
                <div className="flex flex-wrap gap-4">
                  {p.kind !== "new_graphic" && p.exhibit && p.exhibit_id && <Shot label={p.kind === "taken_out" ? "In the answer" : `Now · version ${p.exhibit.n}`} src={exhibitFileUrl(rfpId, p.exhibit_id, p.exhibit.version_id)} />}
                  {p.kind !== "taken_out" && <Shot label="In the file" src={fromFile(p)} />}
                  {p.kind === "taken_out" && <p className="self-center text-muted-foreground">The file&rsquo;s box no longer has it.</p>}
                </div>
                {p.decision === "pending" ? (
                  canWrite && (
                    <span className="flex flex-wrap items-center gap-2">
                      <Button size="sm" variant="outline" pending={pending && busy === `${p.picture_id}:accepted`} disabled={pending} onClick={() => one(p, "accepted")}>
                        Accept
                      </Button>
                      <Button size="sm" variant="ghost" pending={pending && busy === `${p.picture_id}:rejected`} disabled={pending} onClick={() => one(p, "rejected")}>
                        {KEEP[p.kind](p)}
                      </Button>
                    </span>
                  )
                ) : (
                  <p className="text-muted-foreground">{DECIDED[p.kind][p.decision === "accepted" ? 0 : 1]}</p>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {rows.length > 0 ? (
        <ChangesReview rows={rows} decide={decide} acceptApprove={acceptApprove} place={place} placeFact={placeFact} resolves also={{ count: open.length, run: acceptAll }} />
      ) : (
        canWrite &&
        open.length > 1 && (
          <span>
            <Button
              disabled={pending}
              pending={pending && busy === "all"}
              onClick={() => {
                setBusy("all");
                start(async () => {
                  const r = await acceptAll();
                  if (r.accepted) toast(`${r.accepted} ${r.accepted === 1 ? "picture" : "pictures"} accepted.`);
                  for (const x of r.refused) toast.error(`${x.title}: ${x.why}`);
                  setBusy(null);
                  router.refresh();
                });
              }}
            >
              Accept all {open.length}
            </Button>
          </span>
        )
      )}
    </>
  );
}

function Shot({ label, src }: { label: string; src: string }) {
  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      <figcaption className="text-meta text-muted-foreground">{label}</figcaption>
      {/* eslint-disable-next-line @next/next/no-img-element -- the RFP's own file, served by its route */}
      <img src={src} alt={label} loading="lazy" className="block max-h-48 w-auto max-w-full rounded-sm border border-border bg-surface object-contain sm:max-w-72" />
    </figure>
  );
}
