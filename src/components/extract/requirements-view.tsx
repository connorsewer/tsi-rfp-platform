"use client";

import { Search } from "lucide-react";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { useEffect, useMemo, useRef, useState } from "react";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { activatable, typingIn } from "@/components/library/keys";
import { SuggestedPasses, type GateRow } from "./suggested-passes";
import { CitationList, Dock } from "@/components/package/dock";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { usePaletteActs } from "@/components/shell/palette-context";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Tag } from "@/components/tsi/state-pill";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import { MANDATORY_LEVEL } from "@/lib/domain/enums";
import type { ArtifactView, RequirementView, RequirementsData } from "@/lib/extract/requirements-view";
import { cn } from "@/lib/utils";
import { ArtifactRow } from "./artifact-row";
import { LibraryCoverage, LibraryMark, LibraryDetail } from "./library-coverage";
import { COVERAGE_LEVELS, COVERAGE_WORDS } from "@/lib/library/coverage-words";
import { GateForm } from "./gate-form";

const VIEWS = ["all", "gates", "artifacts"] as const;
const KINDS = ["question", "instruction", "boilerplate"] as const;

const PARAMS = {
  filter: parseAsStringLiteral(VIEWS).withDefault("all"),
  kind: parseAsString,
  mandatory: parseAsString,
  q: parseAsString.withDefault(""),
  library: parseAsStringLiteral(COVERAGE_LEVELS),
  req: parseAsString,
};

function GateCell({ gate }: { gate: RequirementView["gate"] }) {
  if (!gate) return null;
  if (gate.disposition !== "unresolved" || gate.decided_by) {
    const e = encode("gate_disposition", gate.disposition);
    return <GovernanceChip {...e} by={gate.decided_by ?? undefined} />;
  }
  return <GovernanceChip {...encode("gate_classification", gate.classification)} suggested />;
}

/**
 * package.md Requirements. The table fills the page; a row opens its detail docked under it,
 * so the evidence panel stays free for the citation. A gate row carries the disposition form.
 */
export function RequirementsView({
  rfpId,
  data,
  actorId,
  actorName,
  record,
  recordPasses,
  readCoverage,
}: {
  rfpId: string;
  data: RequirementsData;
  actorId: string;
  actorName: string;
  record: (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
  recordPasses: (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
  readCoverage?: (rfp_id: string) => Promise<GateActionResult>;
}) {
  const [p, setP] = useQueryStates(PARAMS, { history: "replace" });
  const findRef = useRef<HTMLInputElement>(null);
  const [cursor, setCursor] = useState<string | null>(p.req);

  const matches = useMemo(() => {
    const words = p.q.toLowerCase().split(/\s+/).filter(Boolean);
    return data.rows.filter(
      (r) =>
        (p.filter !== "gates" || r.gate) &&
        (!p.kind || r.kind === p.kind) &&
        (!p.mandatory || r.mandatory === p.mandatory) &&
        (!p.library || r.library?.level === p.library) &&
        words.every((w) => `${r.label} ${r.text} ${r.category}`.toLowerCase().includes(w)),
    );
  }, [data.rows, p.filter, p.kind, p.mandatory, p.library, p.q]);

  const open = data.rows.find((r) => r.id === p.req) ?? null;
  // Audit D-09: the suggested passes still open, settled together on the Gates filter as on Today.
  const passes = useMemo(() => data.rows.filter((r): r is GateRow => r.gate?.classification === "pass_candidate" && r.gate.disposition === "unresolved"), [data.rows]);
  const active = cursor ?? open?.id ?? null;

  const openRow = (id: string | null) => {
    setCursor(id);
    void setP({ req: id });
  };

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && p.req && !typingIn(e.target)) {
        e.preventDefault();
        void setP({ req: null });
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      const key = e.key.toLowerCase();
      if ((key === "j" || key === "k") && matches.length) {
        e.preventDefault();
        const i = matches.findIndex((r) => r.id === active);
        const next = matches[Math.max(0, Math.min(matches.length - 1, i < 0 ? 0 : i + (key === "j" ? 1 : -1)))];
        setCursor(next.id);
        // With the sheet open, J and K walk the open row too, so gates can be settled in a run.
        if (p.req) void setP({ req: next.id });
        document.querySelector(`[data-row="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter" && active && !activatable(e.target)) {
        e.preventDefault();
        void setP({ req: active });
      } else if (key === "g") {
        e.preventDefault();
        void setP({ filter: p.filter === "gates" ? null : "gates" });
      } else if (e.key === "/") {
        e.preventDefault();
        findRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [matches, active, p.req, p.filter, setP]);

  usePaletteActs([
    { id: "gates", label: p.filter === "gates" ? "Show all requirements" : "Show gates only", shortcut: "G", run: () => void setP({ filter: p.filter === "gates" ? null : "gates" }) },
    ...(open ? [{ id: "close", label: `Close ${open.label}`, shortcut: "Esc", run: () => void setP({ req: null }) }] : []),
  ]);

  const f = data.facts;
  const counts = { all: data.rows.length, gates: f.gates, artifacts: data.artifacts.length };

  return (
    <div data-page-bleed data-owns-number-keys={open?.gate ? "" : undefined} className="@container flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-6 pt-4 pb-2">
        <p className="text-[13px] text-muted-foreground">
          {f.requirements} requirements · {f.questions} questions · {f.slots} answer slots · {f.gates} gates{f.gates ? `, ${f.unresolved} unresolved` : ""}
        </p>
        {f.questions > 0 && <LibraryCoverage rfpId={rfpId} coverage={data.coverage} read={readCoverage} onPick={(level) => void setP({ library: level, filter: null })} />}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div role="radiogroup" aria-label="Show" className="flex gap-0.5 rounded-sm bg-gray-100 p-0.5">
            {VIEWS.map((v) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={p.filter === v}
                onClick={() => void setP({ filter: v === "all" ? null : v })}
                className={cn(
                  "inline-flex h-6 items-center gap-1.5 rounded-[4px] px-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-focus",
                  p.filter === v ? "bg-surface text-foreground shadow-raised" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {v === "artifacts" ? "Forms and attachments" : label(v)}
                <span className="font-normal text-tertiary tabular-nums">{counts[v]}</span>
                {v === "gates" && <KbdHint className="ml-0.5">G</KbdHint>}
              </button>
            ))}
          </div>
          {p.filter !== "artifacts" && (
            <>
              <FacetMenu name="Kind" value={p.kind} options={KINDS} onChange={(v) => void setP({ kind: v })} />
              <FacetMenu name="How required" value={p.mandatory} options={MANDATORY_LEVEL} onChange={(v) => void setP({ mandatory: v })} />
              {data.coverage?.at && (
                <FacetMenu name="Library" value={p.library} options={COVERAGE_LEVELS} labelFor={(v) => COVERAGE_WORDS[v as keyof typeof COVERAGE_WORDS]} onChange={(v) => void setP({ library: v as (typeof COVERAGE_LEVELS)[number] | null })} />
              )}
              <label className="ml-auto flex h-7 w-full max-w-[280px] items-center gap-2 rounded-sm border border-border bg-surface px-2 focus-within:outline-2 focus-within:outline-focus">
                <Search aria-hidden className="size-3.5 shrink-0 text-tertiary" />
                <span className="sr-only">Find a requirement</span>
                <input
                  ref={findRef}
                  value={p.q}
                  onChange={(e) => void setP({ q: e.target.value || null })}
                  onKeyDown={(e) => e.key === "Escape" && (e.currentTarget.blur(), void setP({ q: null }))}
                  placeholder="Find by label or text"
                  className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-tertiary"
                />
                <KbdHint>/</KbdHint>
              </label>
            </>
          )}
        </div>
      </div>

      {p.filter === "gates" && passes.length > 1 && (
        <details className="shrink-0 border-t border-border px-6 py-2.5">
          <summary className="w-fit cursor-pointer rounded-xs text-[13px] text-link underline decoration-link/40 underline-offset-2 select-none hover:decoration-link focus-visible:outline-2 focus-visible:outline-focus">
            Record the {passes.length} likely passes together
          </summary>
          <div className="mt-3 max-w-3xl pb-2">
            <SuggestedPasses rfpId={rfpId} actorId={actorId} actorName={actorName} passes={passes} recordPasses={recordPasses} />
          </div>
        </details>
      )}

      {p.filter === "artifacts" ? (
        <Artifacts artifacts={data.artifacts} rfpId={rfpId} actorId={actorId} />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto border-t border-border">
          {matches.length === 0 ? (
            <p className="px-6 py-8 text-[13px] text-muted-foreground">
              {data.rows.length === 0 ? "No requirements yet. Run extraction on Fields." : "Nothing matches these filters."}
            </p>
          ) : (
            <table className="w-full min-w-[720px] table-fixed border-separate border-spacing-0 text-[13px] leading-[18px]" aria-label="Requirements">
              <thead>
                <tr>
                  {[
                    ["Label", "w-[76px] pl-6"],
                    ["Requirement", "w-auto"],
                    ["Kind", "w-[92px] @max-[44rem]:hidden"],
                    ["How required", "w-[104px]"],
                    ["Response", "w-[112px] @max-[52rem]:hidden"],
                    ["Gate", "w-[236px] pr-6"],
                  ].map(([h, c]) => (
                    <th key={h} scope="col" className={cn("sticky top-0 z-10 h-[30px] border-b border-border bg-surface-subtle px-(--cell-px) text-xs font-normal whitespace-nowrap text-muted-foreground", c)}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {matches.map((r) => {
                  const on = r.id === active;
                  return (
                    <tr
                      key={r.id}
                      data-row={r.id}
                      aria-current={r.id === p.req || undefined}
                      onClick={() => openRow(r.id)}
                      className={cn("cursor-pointer", on ? "bg-surface-selected" : "hover:bg-surface-hover")}
                    >
                      <td className={cn("h-(--row-h) max-w-0 truncate border-b border-border px-(--cell-px) pl-6 font-mono text-xs whitespace-nowrap", on && "shadow-[inset_2px_0_0_var(--activity)]")}>{r.label}</td>
                      <td className="max-w-0 border-b border-border px-(--cell-px) whitespace-nowrap" title={r.text}>
                        <span className="flex min-w-0 items-baseline gap-2">
                          <span className="min-w-0 flex-1 truncate">{r.text}</span>
                          <LibraryMark library={r.library} />
                        </span>
                      </td>
                      <td className="max-w-0 truncate border-b border-border px-(--cell-px) whitespace-nowrap @max-[44rem]:hidden">{label(r.kind)}</td>
                      <td className="max-w-0 border-b border-border px-(--cell-px) whitespace-nowrap">
                        <Tag>{label(r.mandatory)}</Tag>
                      </td>
                      <td className="max-w-0 truncate border-b border-border px-(--cell-px) whitespace-nowrap @max-[52rem]:hidden">{label(r.response)}</td>
                      <td className="max-w-0 overflow-hidden border-b border-border px-(--cell-px) pr-6 whitespace-nowrap">
                        <GateCell gate={r.gate} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {open && p.filter !== "artifacts" && <Detail key={open.id} row={open} rfpId={rfpId} actorId={actorId} record={record} onClose={() => void setP({ req: null })} />}
    </div>
  );
}

function Detail({
  row,
  rfpId,
  actorId,
  record,
  onClose,
}: {
  row: RequirementView;
  rfpId: string;
  actorId: string;
  record: (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
  onClose: () => void;
}) {
  const g = row.gate;
  const meta = [label(row.kind), label(row.mandatory), label(row.response), row.character_limit ? `${row.character_limit.toLocaleString()} character limit` : null, row.slot ? `Answer slot ${row.slot}` : null, row.parent_label ? `Part of ${row.parent_label}` : null].filter(Boolean);
  return (
    <Dock
      label={`${row.label} detail`}
      onClose={onClose}
      title={
        <>
          <span className="font-mono">{row.label}</span>
          {g && <span className="font-normal text-muted-foreground"> · {label(g.category)} gate</span>}
        </>
      }
    >
      <div className="grid gap-5 px-6 py-4 @min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          <p className="max-w-[68ch] text-[15px] leading-6 text-pretty">{row.text}</p>
          <p className="text-xs text-muted-foreground">{meta.join(" · ")}</p>
          <div>
            <h3 className="mb-1 text-xs font-medium text-muted-foreground">Where the package says it</h3>
            <CitationList refs={row.citations} />
          </div>
          {row.library && <LibraryDetail library={row.library} />}
        </div>
        {g && (
          <div className="flex min-w-0 flex-col gap-3">
            <div>
              <h3 className="mb-1 flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
                Why the system suggests {encode("gate_classification", g.classification).label.toLowerCase()}
                <ConfidenceMeter value={g.confidence} />
              </h3>
              <p className="max-w-[68ch] text-[13px] leading-5 text-pretty">{g.rationale}</p>
              {g.citations.length > 0 && (
                <div className="mt-1.5">
                  <CitationList refs={g.citations} />
                </div>
              )}
            </div>
            {g.decided_by && (
              <p className="rounded-sm bg-surface-subtle px-3 py-2 text-[13px]">
                <b className="font-medium">{encode("gate_disposition", g.disposition).label}</b> by {g.decided_by}
                {g.decided_at ? `, ${formatDateTime(g.decided_at)}` : ""}
                {g.notes && <span className="block text-muted-foreground">&ldquo;{g.notes}&rdquo;</span>}
              </p>
            )}
            <GateForm rfpId={rfpId} gateId={g.gate_id} current={g.disposition} suggested={g.classification} actorId={actorId} record={record} keys />
          </div>
        )}
      </div>
    </Dock>
  );
}

function Artifacts({ artifacts, rfpId, actorId }: { artifacts: ArtifactView[]; rfpId: string; actorId: string }) {
  if (!artifacts.length) {
    return <p className="border-t border-border px-6 py-8 text-[13px] text-muted-foreground">No artifact named yet. Signed forms and pricing sheets appear here once the instructions name them.</p>;
  }
  return (
    <ul className="min-h-0 flex-1 overflow-auto border-t border-border">
      {artifacts.map((a) => (
        <ArtifactRow key={a.id} rfpId={rfpId} actorId={actorId} artifact={a} />
      ))}
    </ul>
  );
}
