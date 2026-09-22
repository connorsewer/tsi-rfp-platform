import { PendingApprovalChip } from "@/components/rfp/chips";
import type { PolicyValue } from "@/config/policy";
import { label } from "./labels";

export interface PolicyRow {
  path: string;
  entry: PolicyValue<unknown>;
}

function renderValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return value.toLocaleString("en-US");
  if (typeof value === "boolean") return value ? "true" : "false";
  return JSON.stringify(value, null, 2);
}

export function PolicyTable({ rows }: { rows: readonly PolicyRow[] }) {
  return (
    <table className="w-full border-collapse text-[15px]">
      <caption className="sr-only">Policy values, all pending approval</caption>
      <thead>
        <tr className="border-b border-border text-left text-xs uppercase text-muted-foreground">
          <th scope="col" className="px-3 py-2 font-semibold">Path</th>
          <th scope="col" className="px-3 py-2 font-semibold">Value</th>
          <th scope="col" className="px-3 py-2 font-semibold">Approver</th>
          <th scope="col" className="px-3 py-2 font-semibold">Status</th>
          <th scope="col" className="px-3 py-2 font-semibold">Note</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ path, entry }) => {
          const value = renderValue(entry.value);
          const multiline = value.includes("\n");
          return (
            <tr key={path} className="border-b border-border align-top last:border-0">
              <th scope="row" className="px-3 py-3 text-left font-semibold">{path}</th>
              <td className="px-3 py-3">
                {multiline ? (
                  <pre className="max-w-xs overflow-x-auto rounded-sm bg-muted p-2 text-xs">{value}</pre>
                ) : (
                  <span className="tabular-nums">{value}</span>
                )}
              </td>
              <td className="px-3 py-3 text-muted-foreground">{entry.approver}</td>
              <td className="px-3 py-3">{entry.status === "pending_approval" ? <PendingApprovalChip /> : label(entry.status)}</td>
              <td className="max-w-sm px-3 py-3 text-pretty text-sm text-muted-foreground">{entry.note}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
