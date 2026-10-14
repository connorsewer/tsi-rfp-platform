"use client";

import { ChevronRight, Search } from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import { Fragment, useEffect, useRef, useState } from "react";
import { useKeys } from "@/components/shell/keymap";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageHeader } from "@/components/tsi/page-header";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { PolicyDecision, type PolicyActs } from "./policy-decision";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableEmpty, TableFullRow, TableGroupRow, TableHead, TableHeader, TableRow, TableRowHead } from "@/components/ui/table";
import { GROUP_LABEL, type PolicyViewRow } from "@/lib/policy/policy-view";
import { cn } from "@/lib/utils";
import { Tip } from "@/components/tsi/tip";


/**
 * docs/ui/pages/policy.md (WO-UI-29). Every policy value the app runs on, grouped by its first
 * path segment, each naming who must approve it. A super admin approves or changes a value
 * under its open row (D-090). A row's id is its path, so `/policy#decision.decision_sla_hours` lands on it.
 */
export function PolicyView({ rows, edit }: { rows: PolicyViewRow[]; edit: PolicyActs | null }) {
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
  // Rule 7 (change 13): the column's norm is said once, in the count line; only the rows that differ are marked.
  // Connor 14 Oct: rows stay grouped by area, with who approves as a column, not as 32-row approver runs.
  const normPending = pending * 2 > rows.length;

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

  const move = (step: 1 | -1) => {
    const ids = shown.map((r) => r.path);
    const at = cursor ? ids.indexOf(cursor) : -1;
    const next = ids[Math.min(ids.length - 1, Math.max(0, at + step))];
    if (!next) return;
    setCursor(next);
    document.getElementById(next)?.scrollIntoView({ block: "nearest" });
  };

  useKeys(
    [
      { keys: "j", label: "Next value", run: () => move(1) },
      { keys: "k", label: "Previous value", run: () => move(-1) },
      {
        keys: "enter",
        label: "Open or close the selected value",
        run: (e) => {
          if (!cursor || (e.target as HTMLElement | null)?.closest?.("button,a,input")) return false;
          toggle(cursor);
        },
      },
      { keys: "/", label: "Find", run: () => void findRef.current?.focus() },
    ],
    { group: "Policy" },
  );

  if (rows.length === 0) return <EmptyState variant="panel" title="No policy values" body="The app found no policy values to show." />;

  return (
    <div data-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-4 px-4 pt-5 pb-3 @2xl:px-6">
        <PageHeader
          title="Policy"
          meta={
            <>
              {rows.length} values · {approvers.length} approvers ·{" "}
              {allPending ? (
                <PendingApproval className="align-baseline text-table" title="Every value is a proposal until its approver signs off." />
              ) : normPending ? (
                <PendingApproval subject={`${pending} of ${rows.length}`} className="align-baseline text-table" title="A value is a proposal until its approver signs off. Approved values are marked." />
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
      <Table scroll="pane" fixed inset="page" frameClassName="border-t border-border" aria-label={allPending ? "Policy values, all pending approval" : "Policy values"}>
        <TableHeader sticky>
          <TableRow>
            <TableHead className="w-[280px] @max-2xl:w-[36%]">Setting</TableHead>
            <TableHead className="w-auto">Value</TableHead>
            {/* Design audit B14: who can act is the last thing a narrow pane drops. */}
            <TableHead className="w-[260px] @max-2xl:w-[32%]">
              Approver
            </TableHead>
            <TableHead hide="4xl" className="w-[210px]">
              Used on
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups
            .filter((g) => shown.some((r) => r.group === g))
            .map((g) => (
              <Fragment key={g}>
                <TableGroupRow colSpan={4}>
                  {GROUP_LABEL[g] ?? g}
                  <span className="ml-2 font-normal text-muted-foreground tabular-nums">{shown.filter((r) => r.group === g).length}</span>
                </TableGroupRow>
                {shown
                  .filter((r) => r.group === g)
                  .map((r) => {
                    const on = open.has(r.path);
                    const selected = r.path === cursor;
                    return (
                      <Fragment key={r.path}>
                        <TableRow
                          id={r.path}
                          selected={selected}
                          onOpen={() => {
                            setCursor(r.path);
                            toggle(r.path);
                          }}
                          className="scroll-mt-10"
                        >
                          <TableRowHead top>
                            <Tip text={r.path}><button
                              type="button"
                              aria-expanded={on}
                              aria-controls={`${r.path}-note`}
                              onClick={() => {
                                setCursor(r.path);
                                toggle(r.path);
                              }}
                              className="inline-flex items-center gap-1 rounded-xs text-left outline-none focus-visible:focus-ring"
                            >
                              <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", on && "rotate-90")} />
                              {r.setting}
                            </button></Tip>
                          </TableRowHead>
                          <TableCell top className="tabular-nums">
                            {r.value}
                            {r.proposed && <span className="block text-meta text-muted-foreground">Proposed {r.proposed}</span>}
                            {/* Audit A5-24: a value waiting on approval shows Approve and Change without opening the row. */}
                            {edit && !r.approved && <PolicyDecision row={r} acts={edit} />}
                          </TableCell>
                          <TableCell top>
                            {r.status === "pending_approval" ? (
                              normPending ? (
                                r.approver
                              ) : (
                                <PendingApproval approver={r.approver} href={`/policy#${r.path}`} title={r.note || undefined} className="@max-2xl:whitespace-normal" />
                              )
                            ) : normPending ? (
                              <>
                                <span className="font-semibold">Approved</span> <span className="text-muted-foreground">by {r.approved?.by ?? r.approver}</span>
                              </>
                            ) : (
                              r.approved?.by ?? r.approver
                            )}
                          </TableCell>
                          <TableCell top hide="4xl" className="text-muted-foreground">
                            {r.used_on.join(", ")}
                          </TableCell>
                        </TableRow>
                        {on && (
                          <TableFullRow colSpan={4} className="py-2 pl-[2.625rem]">
                              <div id={`${r.path}-note`} className="flex max-w-measure flex-col gap-1.5 text-table">
                                {r.note && <p className="text-pretty">{r.note}</p>}
                                {r.items && (
                                  <ul className="flex list-disc flex-col gap-0.5 pl-4 marker:text-tertiary">
                                    {r.items.map((i) => (
                                      <li key={i}>{i}</li>
                                    ))}
                                  </ul>
                                )}
                                <p className="text-meta text-muted-foreground">
                                  Approver: {r.approvers.join(" and ")}. <span className="@4xl:hidden">Used on {r.used_on.join(", ")}. </span>
                                  <Tip plain text={"Where the value is kept"}><span className="font-mono text-tertiary">
                                    {r.path}
                                  </span></Tip>
                                </p>
                                {edit && r.approved && <PolicyDecision row={r} acts={edit} />}
                              </div>
                          </TableFullRow>
                        )}
                      </Fragment>
                    );
                  })}
              </Fragment>
            ))}
          {shown.length === 0 && <TableEmpty colSpan={4}>Nothing matches the filters.</TableEmpty>}
        </TableBody>
      </Table>
    </div>
  );
}
