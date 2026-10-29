"use client";

import { X } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { usePdf, PdfPage } from "@/components/extract/pdf-page";
import { useCanWrite } from "@/components/shell/who-can";
import { EmptyState } from "@/components/tsi/empty-state";
import { LINK_ALONE, LINK_INLINE } from "@/components/tsi/text-link";
import { exhibitFileUrl } from "@/lib/exhibits/read";
import type { ExhibitEvidence } from "@/lib/evidence/load";
import { cn } from "@/lib/utils";
import { RequirementFind } from "./requirement-find";
import { typeWords, ACCEPT } from "./exhibits-view";
import { useExhibitActs } from "./use-exhibit-acts";
import { useFigureActs } from "./answer-figure";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Chicago" });
const size = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);
const X_BUTTON = "relative grid size-6 place-items-center rounded-xs text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring";

/**
 * D-222: an exhibit in the evidence panel, the way Triage previews a PDF. What it is tied to (each with
 * × to untie), the version in use with the others behind All versions, and its own acts. `onChanged`
 * clears the panel's cache so the preview reads the exhibit again after an act.
 */
export function ExhibitPreview({ data, onChanged }: { data: ExhibitEvidence; onChanged: () => void }) {
  const e = data.exhibit;
  const canWrite = useCanWrite();
  const acts = useExhibitActs(data.rfp_id, onChanged);
  const figureActs = useFigureActs(data.rfp_id);
  const [page, setPage] = useState(1);
  const [tying, setTying] = useState(false);
  const [all, setAll] = useState(false);
  const [w, setW] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const url = exhibitFileUrl(data.rfp_id, e.exhibit_id);
  const pdf = usePdf(e.kind === "pdf" ? `${url}?v=${e.version.version_id}` : null);
  const current = data.versions.find((v) => v.version_id === e.version.version_id) ?? data.versions[0];

  const newVersion = (file: File) => {
    const form = new FormData();
    form.set("exhibit_id", e.exhibit_id);
    form.set("file", file);
    acts.newVersion(form, e.version.version_id, () => {
      if (fileRef.current) fileRef.current.value = "";
    });
  };

  return (
    <div className="flex min-w-0 flex-col gap-3 p-4">
      <p className="text-body font-semibold break-words">
        {e.number !== null && <span className="text-muted-foreground tabular-nums">Exhibit {e.number} · </span>}
        {e.name}
      </p>
      <p className="text-meta text-muted-foreground">
        {typeWords(e)} · {size(e.size_bytes)} · added by {data.added_by}, {day(e.added_at)}
        {e.from_library ? " · from the library" : ""}
      </p>

      <section aria-labelledby="tied-h" className="flex flex-col gap-1.5 border-t border-divider pt-3">
        <div className="flex items-baseline justify-between gap-2">
          <h3 id="tied-h" className="text-table font-semibold">
            Tied to
          </h3>
          {canWrite && !tying && (
            <button type="button" onClick={() => setTying(true)} className={cn(LINK_ALONE, "text-table")}>
              Tie to a requirement
            </button>
          )}
        </div>
        {data.tied.length === 0 && !tying && <p className="text-table text-pretty text-muted-foreground">No requirement yet, so the response lists it with no answer pointing to it.</p>}
        {data.tied.length > 0 && (
          <ul className="flex flex-col">
            {data.tied.map((t) => (
              <li key={t.requirement_id} className="grid grid-cols-[44px_1fr_auto] items-start gap-2 py-1 text-table">
                <Link href={`/rfps/${data.rfp_id}/drafting?requirement=${t.requirement_id}`} className={cn(LINK_ALONE, "tabular-nums")}>
                  {t.label}
                </Link>
                <span className="line-clamp-2 text-muted-foreground">{t.text}</span>
                {canWrite ? (
                  <button type="button" disabled={acts.pending} onClick={() => acts.untie(e.exhibit_id, t.requirement_id)} aria-label={`Untie from ${t.label}`} className={X_BUTTON}>
                    <X aria-hidden className="size-3.5" />
                  </button>
                ) : (
                  <span />
                )}
              </li>
            ))}
          </ul>
        )}
        {tying && (
          <div className="flex flex-col gap-2">
            <RequirementFind
              autoFocus
              questions={data.questions}
              exclude={data.tied.map((t) => t.requirement_id)}
              onPick={(q) => {
                setTying(false);
                acts.tie(e.exhibit_id, q.requirement_id);
              }}
            />
            <button type="button" onClick={() => setTying(false)} className={cn(LINK_INLINE, "w-fit text-meta")}>
              Cancel
            </button>
          </div>
        )}
      </section>

      {(e.in_answers.length > 0 || e.kind === "image") && (
        <section aria-labelledby="in-answers-h" className="flex flex-col gap-1.5 border-t border-divider pt-3">
          <h3 id="in-answers-h" className="text-table font-semibold">
            In answers
          </h3>
          {e.in_answers.length === 0 && <EmptyState variant="inline" className="py-0" title="None yet." />}
          <ul className="flex flex-col">
            {e.in_answers.map((t) => (
              <li key={t.requirement_id} className="grid grid-cols-[1fr_auto] items-start gap-2 py-1 text-table">
                <Link href={`/rfps/${data.rfp_id}/drafting?requirement=${t.requirement_id}`} className={cn(LINK_ALONE, "w-fit tabular-nums")}>
                  {t.label}&rsquo;s answer
                </Link>
                {canWrite ? (
                  <button type="button" disabled={figureActs.pending} onClick={() => figureActs.takeOut(t.requirement_id, e.exhibit_id, onChanged)} aria-label={`Take it out of ${t.label}'s answer`} className={LINK_ALONE}>
                    Take it out
                  </button>
                ) : (
                  <span />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.versions.length > 1 && current && (
        <div className="flex flex-col gap-1.5 border-t border-divider pt-3 text-table">
          <p className="flex flex-wrap items-baseline gap-x-2">
            {all ? (
              <span className="font-semibold">Versions</span>
            ) : (
              <>
                <span className="font-semibold">Version {current.n}</span>
                <span className="text-muted-foreground">
                  {current.by}, {day(current.at)} · {current.how}
                </span>
              </>
            )}
            <button type="button" onClick={() => setAll((a) => !a)} aria-expanded={all} className={cn(LINK_ALONE, "ml-auto")}>
              {all ? "Hide versions" : `All versions · ${data.versions.length}`}
            </button>
          </p>
          {all && (
            <ul aria-label="Versions" className="flex flex-col divide-y divide-divider">
              {data.versions.map((v) => (
                <li key={v.version_id} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
                  <span className="tabular-nums">Version {v.n}</span>
                  <span className="text-muted-foreground">
                    {v.by}, {day(v.at)} · {v.how}
                  </span>
                  <span className="ml-auto flex gap-3">
                    <a href={`${url}?v=${v.version_id}&download`} className={LINK_ALONE}>
                      Download
                    </a>
                    {v.version_id === e.version.version_id ? (
                      <span className="text-muted-foreground">In use</span>
                    ) : (
                      canWrite && (
                        <button type="button" disabled={acts.pending} onClick={() => acts.restore(e.exhibit_id, v.version_id, e.version.version_id)} className={LINK_ALONE}>
                          Use this one
                        </button>
                      )
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 border-t border-divider pt-3 text-table">
        {e.kind === "pdf" && pdf.doc && pdf.doc.numPages > 1 && (
          <span className="flex items-center gap-1 text-muted-foreground tabular-nums">
            <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className={X_BUTTON}>
              ‹
            </button>
            Page {page} of {pdf.doc.numPages}
            <button type="button" aria-label="Next page" disabled={page >= pdf.doc.numPages} onClick={() => setPage((p) => Math.min(pdf.doc!.numPages, p + 1))} className={X_BUTTON}>
              ›
            </button>
          </span>
        )}
        <span className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
          {canWrite && (
            <>
              <input ref={fileRef} type="file" accept={ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(ev) => ev.target.files?.[0] && newVersion(ev.target.files[0])} />
              <button type="button" disabled={acts.pending} onClick={() => fileRef.current?.click()} className={LINK_ALONE}>
                Upload a new version
              </button>
            </>
          )}
          <a href={`${url}?download`} className={LINK_ALONE}>
            Download
          </a>
          {canWrite && (
            <button type="button" disabled={acts.pending} onClick={() => acts.takeOff(e.exhibit_id)} className={LINK_ALONE}>
              Remove from this RFP
            </button>
          )}
        </span>
      </div>

      <div
        ref={(el) => {
          if (el && el.clientWidth !== w) setW(el.clientWidth);
        }}
        className="w-full"
      >
        {e.kind === "image" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`${url}?v=${e.version.version_id}`} alt={e.name} className="w-full rounded-xs border border-border" />
        ) : e.kind === "pdf" ? (
          pdf.error ? (
            <p className="text-meta text-muted-foreground">The PDF didn&rsquo;t open here. Download it to read it.</p>
          ) : pdf.doc && w > 0 ? (
            <div className="shadow-raised">
              <PdfPage doc={pdf.doc} page={Math.min(page, pdf.doc.numPages)} width={w} overlays={[]} active={new Set()} label={`${e.name}, page ${page}`} />
            </div>
          ) : (
            <p className="text-meta text-muted-foreground">Opening {e.name}…</p>
          )
        ) : (
          <p className="text-table text-pretty text-muted-foreground">A {typeWords(e)} file has no preview here. Download it to open it.</p>
        )}
      </div>
    </div>
  );
}
