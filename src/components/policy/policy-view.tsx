"use client";

import { ChevronRight, Search } from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import { Fragment, useEffect, useRef, useState } from "react";
import { typingIn } from "@/components/library/keys";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { GROUP_LABEL, type PolicyViewRow } from "@/lib/policy/policy-view";
import { cn } from "@/lib/utils";

const TH = "sticky top-0 z-10 h-[30px] border-b border-border bg-surface-subtle px-(--cell-px) text-left text-xs font-normal whitespace-nowrap text-muted-foreground";
const TD = "border-b border-border px-(--cell-px) py-1.5 align-top";

/**
 * docs/ui/pages/policy.md (WO-UI-29). Every policy value the app runs on, grouped by its first
 * path segment, each naming who must approve it. Read-only: approval is a code change
 * (AGENTS.md rule 9). A row's id is its path, so `/policy#decision.decision_sla_hours` lands on it.
 */
export function PolicyView({ rows }: { rows: PolicyViewRow[] }) {
  const [p, setP] = useQueryStates({ group: parseAsString, approver: parseAsString, q: parseAsString }, { history: "replace" });
  const [cursor, setCursor] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const findRef = useRef<HTMLInputElement>(null);

  const q = (p.q ?? "").toLowerCase().trim();
  const shown = rows.filter(
    (r) =>
      (!p.group || r.group === p.group) &&
      (!p.approver || r.approvers.includes(p.approver)) &&
      (!q || r.setting.toLowerCase().includes(q) || r.path.toLowerCase().includes(q) || r.value.toLowerCase().includes(q)),
  );
  const groups = [...new Set(rows.map((r) => r.group))];
  const approvers = [...new Set(rows.flatMap((r) => r.approvers))].sort();
  const pending = rows.filter((r) => r.status === "pending_approval").length;

  const toggle = (path: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  // Deep link from a PendingApproval marker elsewhere: select, open and scroll to the row.
  useEffect(() => {
    function land() {
      const path = decodeURIComponent(window.location.hash.slice(1));
      if (!path || !rows.some((r) => r.path === path)) return;
      setCursor(path);
      setOpen(new Set([path]));
      requestAnimationFrame(() => document.getElementById(path)?.scrollIntoView({ block: "center" }));
    }
    land();
    window.addEventListener("hashchange", land);
    return () => window.removeEventListener("hashchange", land);
  }, [rows]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typingIn(e.target)) return;
      const k = e.key.toLowerCase();
      const ids = shown.map((r) => r.path);
      const at = cursor ? ids.indexOf(cursor) : -1;
      if (k === "j" || k === "k") {
        e.preventDefault();
        const next = ids[Math.min(ids.length - 1, Math.max(0, at + (k === "j" ? 1 : -1)))];
        if (next) {
          setCursor(next);
          document.getElementById(next)?.scrollIntoView({ block: "nearest" });
        }
      } else if (k === "enter" && cursor && !(e.target as HTMLElement | null)?.closest?.("button,a,input")) {
        e.preventDefault();
        toggle(cursor);
      } else if (e.key === "/") {
        e.preventDefault();
        findRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (rows.length === 0) return <p className="px-6 py-8 text-[13px] text-muted-foreground">No policy values found in src/config/policy.ts.</p>;

  return (
    <div data-bleed className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-2 px-6 pt-5 pb-3">
        <div>
          <h1 className="text-lg font-semibold" title="Configuration, not an approved rule. Values change in src/config/policy.ts.">
            Policy
          </h1>
          <p className="text-[13px] text-muted-foreground">
            {rows.length} values · {pending === rows.length ? "all pending approval" : `${pending} pending approval`} · {approvers.length} approvers
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <FacetMenu name="Group" value={p.group} options={groups} onChange={(v) => void setP({ group: v })} labelFor={(g) => GROUP_LABEL[g] ?? g} />
          <FacetMenu name="Approver" value={p.approver} options={approvers} onChange={(v) => void setP({ approver: v })} labelFor={(a) => a} />
          <label className="relative">
            <span className="sr-only">Find a policy value</span>
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              ref={findRef}
              value={p.q ?? ""}
              onChange={(e) => void setP({ q: e.target.value || null })}
              placeholder="Find"
              className="h-7 w-48 rounded-sm border border-border-strong bg-surface pr-2 pl-7 text-[13px] outline-offset-1 placeholder:text-tertiary focus-visible:outline-2 focus-visible:outline-focus"
            />
          </label>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-t border-border">
        <table className="w-full min-w-[960px] table-fixed border-separate border-spacing-0 text-[13px] leading-[18px]" aria-label="Policy values, all pending approval">
          <thead>
            <tr>
              <th scope="col" className={cn(TH, "w-[280px] pl-6")}>
                Setting
              </th>
              <th scope="col" className={cn(TH, "w-auto")}>
                Value
              </th>
              <th scope="col" className={cn(TH, "w-[300px]")}>
                Status
              </th>
              <th scope="col" className={cn(TH, "w-[210px] pr-6")}>
                Used on
              </th>
            </tr>
          </thead>
          <tbody>
            {groups
              .filter((g) => shown.some((r) => r.group === g))
              .map((g) => (
                <Fragment key={g}>
                  <tr>
                    <th scope="colgroup" colSpan={4} className="border-b border-border bg-surface px-6 pt-4 pb-1.5 text-left text-xs font-semibold">
                      {GROUP_LABEL[g] ?? g}
                    </th>
                  </tr>
                  {shown
                    .filter((r) => r.group === g)
                    .map((r) => {
                      const on = open.has(r.path);
                      const selected = r.path === cursor;
                      return (
                        <Fragment key={r.path}>
                          <tr
                            id={r.path}
                            aria-selected={selected || undefined}
                            onClick={(e) => {
                              if ((e.target as HTMLElement).closest("a")) return;
                              setCursor(r.path);
                              toggle(r.path);
                            }}
                            className={cn("scroll-mt-10 cursor-pointer", selected ? "bg-surface-selected" : "hover:bg-surface-hover")}
                          >
                            <th scope="row" className={cn(TD, "pl-6 text-left font-normal", selected && "shadow-[inset_2px_0_0_var(--activity)]")}>
                              <button
                                type="button"
                                aria-expanded={on}
                                aria-controls={`${r.path}-note`}
                                title={r.path}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setCursor(r.path);
                                  toggle(r.path);
                                }}
                                className="inline-flex items-center gap-1 rounded-sm text-left outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus"
                              >
                                <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", on && "rotate-90")} />
                                {r.setting}
                              </button>
                            </th>
                            <td className={cn(TD, "tabular-nums")}>{r.value}</td>
                            <td className={TD}>
                              {r.status === "pending_approval" ? (
                                <PendingApproval approver={r.approver} href={`/policy#${r.path}`} title={r.note || undefined} />
                              ) : (
                                <span className="text-xs">Approved by {r.approver}</span>
                              )}
                            </td>
                            <td className={cn(TD, "pr-6 text-muted-foreground")}>{r.used_on.join(", ")}</td>
                          </tr>
                          {on && (
                            <tr id={`${r.path}-note`} className={selected ? "bg-surface-selected" : undefined}>
                              <td colSpan={4} className="border-b border-border py-2 pr-6 pl-[2.625rem]">
                                <div className="flex max-w-[72ch] flex-col gap-1.5 text-[13px]">
                                  {r.note && <p className="text-pretty">{r.note}</p>}
                                  {r.items && (
                                    <ul className="flex list-disc flex-col gap-0.5 pl-4 marker:text-tertiary">
                                      {r.items.map((i) => (
                                        <li key={i}>{i}</li>
                                      ))}
                                    </ul>
                                  )}
                                  <p className="text-xs text-muted-foreground">
                                    <span className="font-mono">{r.path}</span> in src/config/policy.ts. Approval is a code change, signed off by {r.approvers.join(" and ")}.
                                  </p>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                </Fragment>
              ))}
            {shown.length === 0 && (
              <tr>
                <td colSpan={4} className="px-6 py-6 text-muted-foreground">
                  Nothing matches the filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
