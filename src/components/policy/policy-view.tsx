"use client";

import { ChevronRight, Search } from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import { Fragment, useEffect, useRef, useState } from "react";
import { typingIn } from "@/components/library/keys";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageHeader } from "@/components/tsi/page-header";
import { SettingsNav } from "@/components/shell/settings-nav";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { Input } from "@/components/ui/input";
import { GROUP_LABEL, type PolicyViewRow } from "@/lib/policy/policy-view";
import { cn } from "@/lib/utils";

const TH = "sticky top-0 z-10 h-row-head border-b border-border bg-surface-subtle px-(--cell-px) text-left text-meta font-medium whitespace-nowrap text-muted-foreground";
const TD = "border-b border-border px-(--cell-px) py-2 align-top";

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
  // Exceptions only: when every value waits on approval, say it once, not on every row.
  const allPending = pending === rows.length;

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

  if (rows.length === 0) return <EmptyState variant="panel" title="No policy values" body="The app found nothing in src/config/policy.ts." />;

  return (
    <div data-bleed className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-4 px-6 pt-5 pb-3">
        <PageHeader
          title="Settings"
          nav={<SettingsNav />}
          meta={
            <>
              {rows.length} values · {approvers.length} approvers ·{" "}
              {allPending ? (
                <PendingApproval className="align-baseline text-table" title="Every value is a proposal until its approver signs off. Approval is a code change in src/config/policy.ts." />
              ) : (
                `${pending} pending approval`
              )}
            </>
          }
        />
        <div className="flex flex-wrap items-center gap-2">
          <FacetMenu name="Group" value={p.group} options={groups} onChange={(v) => void setP({ group: v })} labelFor={(g) => GROUP_LABEL[g] ?? g} />
          <FacetMenu name="Approver" value={p.approver} options={approvers} onChange={(v) => void setP({ approver: v })} labelFor={(a) => a} />
          <label className="relative">
            <span className="sr-only">Find a policy value</span>
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input ref={findRef} value={p.q ?? ""} onChange={(e) => void setP({ q: e.target.value || null })} placeholder="Find" className="h-7 w-52 pl-7" />
          </label>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-t border-border">
        <table className="w-full min-w-[960px] table-fixed border-separate border-spacing-0 text-table tabular-nums" aria-label={allPending ? "Policy values, all pending approval" : "Policy values"}>
          <thead>
            <tr>
              <th scope="col" className={cn(TH, "w-[280px] pl-6")}>
                Setting
              </th>
              <th scope="col" className={cn(TH, "w-auto")}>
                Value
              </th>
              <th scope="col" className={cn(TH, "w-[260px]")}>
                {allPending ? "Approver" : "Status"}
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
                    <th scope="colgroup" colSpan={4} className="border-b border-border bg-surface px-6 pt-5 pb-2 text-left text-table font-semibold">
                      {GROUP_LABEL[g] ?? g}
                      <span className="ml-2 text-meta font-normal text-muted-foreground">{shown.filter((r) => r.group === g).length}</span>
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
                            data-selected={selected || undefined}
                            onClick={(e) => {
                              if ((e.target as HTMLElement).closest("a")) return;
                              setCursor(r.path);
                              toggle(r.path);
                            }}
                            className={cn("scroll-mt-10 cursor-pointer transition-colors duration-(--dur-1)", selected ? "bg-surface-selected" : "hover:bg-surface-hover")}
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
                                className="inline-flex items-center gap-1 rounded-xs text-left outline-none focus-visible:focus-ring"
                              >
                                <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", on && "rotate-90")} />
                                {r.setting}
                              </button>
                            </th>
                            <td className={cn(TD, "tabular-nums")}>{r.value}</td>
                            <td className={TD}>
                              {allPending ? (
                                r.approver
                              ) : r.status === "pending_approval" ? (
                                <PendingApproval approver={r.approver} href={`/policy#${r.path}`} title={r.note || undefined} />
                              ) : (
                                <span className="text-meta">Approved by {r.approver}</span>
                              )}
                            </td>
                            <td className={cn(TD, "pr-6 text-muted-foreground")}>{r.used_on.join(", ")}</td>
                          </tr>
                          {on && (
                            <tr id={`${r.path}-note`} className={selected ? "bg-surface-selected" : undefined}>
                              <td colSpan={4} className="border-b border-border py-2 pr-6 pl-[2.625rem]">
                                <div className="flex max-w-[72ch] flex-col gap-1.5 text-table">
                                  {r.note && <p className="text-pretty">{r.note}</p>}
                                  {r.items && (
                                    <ul className="flex list-disc flex-col gap-0.5 pl-4 marker:text-tertiary">
                                      {r.items.map((i) => (
                                        <li key={i}>{i}</li>
                                      ))}
                                    </ul>
                                  )}
                                  <p className="text-meta text-muted-foreground">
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
