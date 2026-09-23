"use client";

import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown, Search } from "lucide-react";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { useEffect, useMemo, useRef, useState } from "react";
import { typingIn } from "@/components/library/keys";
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
import { GateForm } from "./gate-form";

const VIEWS = ["all", "gates", "artifacts"] as const;
const KINDS = ["question", "instruction", "boilerplate"] as const;

const PARAMS = {
  filter: parseAsStringLiteral(VIEWS).withDefault("all"),
  kind: parseAsString,
  mandatory: parseAsString,
  q: parseAsString.withDefault(""),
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

function FacetMenu({ name, value, options, onChange }: { name: string; value: string | null; options: readonly string[]; onChange: (v: string | null) => void }) {
  const ITEM = "flex h-7 cursor-default items-center gap-2 rounded-sm pr-2 pl-1.5 outline-none select-none data-highlighted:bg-surface-hover";
  return (
    <Menu.Root>
      <Menu.Trigger
        className={cn(
          "inline-flex h-7 items-center gap-1 rounded-sm border px-2 text-[13px] outline-none hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-focus data-popup-open:bg-surface-hover",
          value ? "border-activity bg-selection font-medium" : "border-border-strong bg-surface",
        )}
      >
        {name}
        {value && <span className="text-muted-foreground">: {label(value)}</span>}
        <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align="start" className="z-50">
          <Menu.Popup className="min-w-[180px] rounded-md border border-border bg-popover p-1 text-[13px] text-popover-foreground shadow-overlay outline-none">
            <Menu.RadioGroup value={value ?? ""} onValueChange={(v) => onChange((v as string) || null)}>
              {["", ...options].map((o) => (
                <Menu.RadioItem key={o || "any"} value={o} className={ITEM}>
                  <span className="grid size-4 place-items-center">
                    <Menu.RadioItemIndicator>
                      <Check aria-hidden className="size-3.5" />
                    </Menu.RadioItemIndicator>
                  </span>
                  {o ? label(o) : "Any"}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/**
 * package.md Requirements. The table fills the page; a row opens its detail docked under it,
 * so the evidence panel stays free for the citation. A gate row carries the disposition form.
 */
export function RequirementsView({
  rfpId,
  data,
  actorId,
  record,
}: {
  rfpId: string;
  data: RequirementsData;
  actorId: string;
  record: (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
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
        words.every((w) => `${r.label} ${r.text} ${r.category}`.toLowerCase().includes(w)),
    );
  }, [data.rows, p.filter, p.kind, p.mandatory, p.q]);

  const open = data.rows.find((r) => r.id === p.req) ?? null;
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
      } else if (e.key === "Enter" && active) {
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
                {label(v)}
                <span className="font-normal text-tertiary tabular-nums">{counts[v]}</span>
                {v === "gates" && <KbdHint className="ml-0.5">G</KbdHint>}
              </button>
            ))}
          </div>
          {p.filter !== "artifacts" && (
            <>
              <FacetMenu name="Kind" value={p.kind} options={KINDS} onChange={(v) => void setP({ kind: v })} />
              <FacetMenu name="Mandatory" value={p.mandatory} options={MANDATORY_LEVEL} onChange={(v) => void setP({ mandatory: v })} />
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

      {p.filter === "artifacts" ? (
        <Artifacts artifacts={data.artifacts} />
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
                    ["Mandatory", "w-[104px]"],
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
                      <td className="max-w-0 truncate border-b border-border px-(--cell-px) whitespace-nowrap" title={r.text}>
                        {r.text}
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

function Artifacts({ artifacts }: { artifacts: ArtifactView[] }) {
  if (!artifacts.length) {
    return <p className="border-t border-border px-6 py-8 text-[13px] text-muted-foreground">No artifact named yet. Signed forms and pricing sheets appear here once the instructions name them.</p>;
  }
  return (
    <ul className="min-h-0 flex-1 overflow-auto border-t border-border">
      {artifacts.map((a) => (
        <li key={a.id} className="flex flex-col gap-1.5 border-b border-border px-6 py-3">
          <span className="flex items-center gap-2 text-[13px]">
            <span className="font-medium">{a.name}</span>
            {a.provided ? <GovernanceChip family="supports" label="Provided" icon="circle-check" /> : <GovernanceChip family="unverified" label="Not provided" icon="circle-dashed" />}
          </span>
          <CitationList refs={a.citations} />
        </li>
      ))}
    </ul>
  );
}
