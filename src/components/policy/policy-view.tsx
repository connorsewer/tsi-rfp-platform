"use client";

import { ChevronRight, Landmark } from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import { Fragment, useEffect, useRef, useState } from "react";
import { useKeys } from "@/components/shell/keymap";
import { FindField } from "@/components/tsi/list-toolbar";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageHeader } from "@/components/tsi/page-header";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { PolicyDecision, type PolicyActs } from "./policy-decision";
import { Table, TableBody, TableCell, TableEmpty, TableFullRow, TableGroupRow, TableHead, TableHeader, TableRow, TableRowHead } from "@/components/ui/table";
import { GROUP_LABEL, type PolicyViewRow } from "@/lib/policy/policy-view";
import { cn } from "@/lib/utils";
import { TextLink } from "@/components/tsi/text-link";


/**
 * docs/ui/pages/policy.md (WO-UI-29). Every policy value the app runs on, grouped by its first
 * path segment, each naming who must approve it. A super admin approves or changes a value
 * under its open row (D-090). A row's id is its path, so `/policy#decision.decision_sla_hours` lands on it.
 */
export function PolicyView({ rows, edit }: { rows: PolicyViewRow[]; edit: PolicyActs | null }) {
  const [p, setP] = useQueryStates({ group: parseAsString, approver: parseAsString, status: parseAsString, q: parseAsString }, { history: "replace" });
  const [cursor, setCursor] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  // L-12: groups start closed except the first; a filter, a find or a deep link opens what it names.
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set(rows.slice(0, 1).map((r) => r.group)));
  const findRef = useRef<HTMLInputElement>(null);

  const q = (p.q ?? "").toLowerCase().trim();
  const shown = rows.filter(
    (r) =>
      (!p.group || r.group === p.group) &&
      (!p.approver || r.approvers.includes(p.approver)) &&
      (!p.status || (p.status === "pending" ? r.status === "pending_approval" : r.status !== "pending_approval")) &&
      (!q || [r.setting, r.effect, r.path, r.value].some((t) => t.toLowerCase().includes(q))),
  );
  const groups = [...new Set(rows.map((r) => r.group))];
  const approvers = [...new Set(rows.flatMap((r) => r.approvers))].sort();
  const pending = rows.filter((r) => r.status === "pending_approval").length;
  // Exceptions only: when every value waits on approval, say it once, not on every row.
  const allPending = pending === rows.length;
  // Rule 7 (change 13): the column's norm is said once, in the count line; only the rows that differ are marked.
  // Connor 14 Oct: rows stay grouped by area, with who approves as a column, not as 32-row approver runs.
  const normPending = pending * 2 > rows.length;

  const searching = !!(p.group || p.approver || p.status || q);
  const groupOpen = (g: string) => searching || openGroups.has(g);
  const toggleGroup = (g: string) =>
    setOpenGroups((s) => {
      const next = new Set(s);
      if (next.has(g)) next.delete(g);
      else next.add(g);
      return next;
    });
  // A row has something to open when it has a list, or Details and acts for a super admin.
  const expands = (r: PolicyViewRow) => !!(r.items?.length || edit);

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
      setOpenGroups((s) => new Set(s).add(rows.find((r) => r.path === path)!.group));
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
      { keys: "j", moves: true, label: "Next value", run: () => move(1) },
      { keys: "k", moves: true, label: "Previous value", run: () => move(-1) },
      {
        keys: "enter",
        moves: true,
        label: "Open or close the selected value",
        run: (e) => {
          if (!cursor || (e.target as HTMLElement | null)?.closest?.("button,a,input")) return false;
          toggle(cursor);
        },
      },
      { keys: "/", moves: true, label: "Find", run: () => void findRef.current?.focus() },
    ],
    { group: "Policy" },
  );

  if (rows.length === 0) return <EmptyState icon={Landmark} variant="panel" title="No policy values" body="The app found no policy values to show." />;

  return (
    <div data-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-4 px-4 pt-5 pb-3 @xl:px-7">
        <PageHeader
          title="Policy"
          meta={
            <>
              {rows.length} values · {approvers.length} approvers ·{" "}
              {allPending ? (
                <PendingApproval className="align-baseline text-table" title="Every value is a proposal until its approver signs off." />
              ) : normPending ? (
                <PendingApproval subject={`${pending} of ${rows.length}`} href="/policy?status=pending" className="align-baseline text-table" title="A value is a proposal until its approver signs off. Approved values are marked. Press to list the pending ones." />
              ) : (
                `${pending} pending approval`
              )}
            </>
          }
        />
        <div className="flex flex-wrap items-center gap-2">
          <FacetMenu name="Group" value={p.group} options={groups} onChange={(v) => void setP({ group: v })} labelFor={(g) => GROUP_LABEL[g] ?? g} />
          <FacetMenu name="Approver" value={p.approver} options={approvers} onChange={(v) => void setP({ approver: v })} labelFor={(a) => a} />
          {/* The one number a person will want to open: the values still waiting on their approver. */}
          {pending > 0 && pending < rows.length && (
            <FacetMenu name="Status" value={p.status} options={["pending", "approved"]} onChange={(v) => void setP({ status: v })} labelFor={(s) => (s === "pending" ? `Pending approval · ${pending}` : `Approved · ${rows.length - pending}`)} anyLabel="Every value" />
          )}
          <FindField ref={findRef} value={p.q ?? ""} onChange={(q) => void setP({ q })} label="Find a policy value" />
        </div>
      </div>
      {/* On a phone each value is a phone row (D-286): the setting and what it moves, then the value, then who approves it. */}
      <Table scroll="pane" fixed stack inset="page" frameClassName="border-t border-border" aria-label={allPending ? "Policy values, all pending approval" : "Policy values"}>
        <TableHeader sticky>
          <TableRow>
            {/* D-357 (L-28): columns by content. The setting is the column a person scans, so it takes the free width and its
                name keeps one line; Value, Approver and Used on are as wide as their usual words. */}
            <TableHead className="w-auto">Setting</TableHead>
            <TableHead className="w-[220px] @max-2xl:w-[35%]">Value</TableHead>
            {/* Who can act is the last thing a narrow pane drops. */}
            <TableHead className="w-[180px] @max-2xl:w-[30%]">
              Approver
            </TableHead>
            <TableHead hide="4xl" className="w-[160px]">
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
                  <button
                    type="button"
                    aria-expanded={groupOpen(g)}
                    disabled={searching}
                    onClick={() => toggleGroup(g)}
                    className="inline-flex items-center gap-1 rounded-xs text-left outline-none focus-visible:focus-ring pointer-coarse:min-h-11"
                  >
                    <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", groupOpen(g) && "rotate-90")} />
                    {GROUP_LABEL[g] ?? g}
                    <span className="ml-1 font-normal text-muted-foreground tabular-nums">{shown.filter((r) => r.group === g).length}</span>
                  </button>
                </TableGroupRow>
                {(groupOpen(g) ? shown : [])
                  .filter((r) => r.group === g)
                  .map((r) => {
                    const can = expands(r);
                    const on = can && open.has(r.path);
                    const selected = r.path === cursor;
                    return (
                      <Fragment key={r.path}>
                        <TableRow
                          id={r.path}
                          selected={selected}
                          onOpen={() => {
                            setCursor(r.path);
                            if (can) toggle(r.path);
                          }}
                          className="scroll-mt-10"
                        >
                          <TableRowHead top stack="lead" className="whitespace-normal">
                            {can ? (
                              <button
                                type="button"
                                aria-expanded={on}
                                aria-controls={`${r.path}-note`}
                                onClick={() => {
                                  setCursor(r.path);
                                  toggle(r.path);
                                }}
                                className="flex max-w-full items-start gap-1 rounded-xs text-left outline-none focus-visible:focus-ring"
                              >
                                <ChevronRight aria-hidden className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", on && "rotate-90")} />
                                <span className="text-pretty">{r.setting}</span>
                              </button>
                            ) : (
                              // Nothing to open, so no chevron; the name lines up with the ones that have one.
                              <span className="block pl-[1.125rem] text-pretty">{r.setting}</span>
                            )}
                            {/* D-255: what moves when the value moves, always in view. */}
                            {r.effect && <span className="mt-0.5 block pl-[1.125rem] text-meta font-normal text-pretty text-muted-foreground">{r.effect}</span>}
                          </TableRowHead>
                          <TableCell top stack="meta" className="max-w-0 whitespace-normal tabular-nums max-sm:pl-[1.125rem]! max-sm:text-foreground">
                            <span className="block text-pretty break-words">{r.value}</span>
                            {r.proposed && <span className="block text-meta text-muted-foreground">Proposed {r.proposed}</span>}
                            {/* A value waiting on approval shows Approve and Change without opening the row. */}
                            {edit && !r.approved && <PolicyDecision row={r} acts={edit} />}
                          </TableCell>
                          <TableCell top stack="meta" className="max-sm:pl-[1.125rem]!">
                            {r.status === "pending_approval" ? (
                              normPending ? (
                                <>
                                  {/* The phone row has no header, so it names what the name is. */}
                                  <span className="hidden max-sm:inline">Approver: </span>
                                  {r.approver}
                                </>
                              ) : (
                                <PendingApproval approver={r.approver} href={`/policy#${r.path}`} className="@max-2xl:whitespace-normal" />
                              )
                            ) : normPending ? (
                              <>
                                <span className="text-muted-foreground">Approved by {r.approved?.by ?? r.approver}</span>
                              </>
                            ) : (
                              <>
                                <span className="hidden max-sm:inline">Approved by </span>
                                {r.approved?.by ?? r.approver}
                              </>
                            )}
                          </TableCell>
                          <TableCell top hide="4xl" className="max-w-0 text-muted-foreground">
                            <UsedOn row={r} />
                          </TableCell>
                        </TableRow>
                        {on && (
                          <TableFullRow colSpan={4} className="py-2 pl-[2.625rem]">
                              <div id={`${r.path}-note`} className="flex max-w-measure flex-col gap-1.5 text-table">
                                {r.items && (
                                  <ul className="flex list-disc flex-col gap-0.5 pl-4 marker:text-tertiary">
                                    {r.items.map((i) => (
                                      <li key={i}>{i}</li>
                                    ))}
                                  </ul>
                                )}
                                {/* The Used on column drops at narrow widths; the open row says it instead. */}
                                {r.used_on.length > 0 && (
                                  <p className="text-meta text-muted-foreground @4xl:hidden">
                                    Used on <UsedOn row={r} inline />.
                                  </p>
                                )}
                                {/* D-255: how the value was set, and where it is kept, for super admins only. */}
                                {edit && (
                                  <details className="group text-meta text-muted-foreground">
                                    <summary className="w-fit cursor-pointer rounded-xs outline-none select-none focus-visible:focus-ring">Details</summary>
                                    <div className="mt-1 flex flex-col gap-1 pl-3">
                                      {r.raw_line && <p>The number itself: <span className="tabular-nums text-foreground">{r.raw_line}</span></p>}
                                      {r.note && <p className="text-pretty">{r.note}</p>}
                                      <p>
                                        Kept at <span className="font-mono text-tertiary">{r.path}</span>
                                      </p>
                                    </div>
                                  </details>
                                )}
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

/** The pages a value is used on, each one that is a page of its own as a link. */
function UsedOn({ row, inline }: { row: PolicyViewRow; inline?: boolean }) {
  return (
    <>
      {row.used_on.map((u, i) => (
        <Fragment key={u}>
          {i > 0 && ", "}
          {row.used_on_links[u] ? (
            <TextLink href={row.used_on_links[u]} inline={inline}>
              {u}
            </TextLink>
          ) : (
            u
          )}
        </Fragment>
      ))}
    </>
  );
}
