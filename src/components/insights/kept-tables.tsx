"use client";

import { useRouter } from "next/navigation";
import { useRef } from "react";
import { toast } from "sonner";
import { TableBlockView } from "@/components/ask/blocks/table-block";
import { TextLink } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import type { KeptTable } from "@/lib/insights/kept";
import { TABLES_ROUTE, useInsightsAdd } from "./add-provider";

/**
 * D-191: Insights' Mine view. The tables the person added from Ask, newest first, each filled again
 * from its page as they open it (lib/insights/kept.ts). One that can't be filled says why in the
 * page's words, with Remove beside it. What a table says goes to the app's toasts: this view adds
 * no live region of its own.
 */
export function KeptTables({ tables }: { tables: KeptTable[] }) {
  const router = useRouter();
  const insights = useInsightsAdd();
  const list = useRef<HTMLDivElement>(null);

  if (!tables.length) return <p className="text-table text-muted-foreground">Tables you add from Ask show here, kept current.</p>;

  const remove = async (table_id: string) => {
    try {
      const res = await fetch(TABLES_ROUTE, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ table_id }) });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      // One already taken off elsewhere is off either way.
      if (!body?.ok && res.status !== 404) return void toast.error(body?.message ?? "That didn't change. Try again.");
    } catch {
      return void toast.error("That didn't change. Try again.");
    }
    insights.forget();
    toast("Removed from Insights.");
    // Focus stays in the list the table left, rather than falling to the page.
    list.current?.focus();
    router.refresh();
  };

  return (
    <div ref={list} tabIndex={-1} role="group" aria-label="Your tables" className="grid items-start gap-6 outline-none xl:grid-cols-2">
      {tables.map((t) =>
        t.shown.ok ? (
          <TableBlockView key={t.table_id} block={t.shown.block} say={(line) => toast(line)} remove={() => void remove(t.table_id)} />
        ) : (
          <section key={t.table_id} aria-label={t.title} className="flex flex-col gap-1.5 rounded-md border border-border px-2.5 py-2">
            <h3 className="text-table font-semibold text-pretty">{t.opens ? <TextLink href={t.opens}>{t.title}</TextLink> : t.title}</h3>
            <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-table text-muted-foreground">
              <span className="text-pretty">{t.shown.says}</span>
              <Button type="button" variant="outline" size="xs" onClick={() => void remove(t.table_id)}>
                Remove
              </Button>
            </p>
          </section>
        ),
      )}
    </div>
  );
}
