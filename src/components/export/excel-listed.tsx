import type { ReactNode } from "react";
import { formatDateTime } from "@/components/rfp/dates";
import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { LISTED_WORDS, type BroughtBefore, type ExcelBackSummary, type ExcelListed as Listed } from "@/lib/export/excel-back";
import { excelGroups } from "@/lib/export/upload-lines";

/**
 * D-505. What an Excel copy brought back that is not a proposed change, in the groups the count line
 * names: edits brought back before, answers not brought back, and other cells to read. Each line is
 * the cell's place, then why. Nothing here reaches the final file, which is always made again from the
 * buyer's original and the approved answers.
 */
export function ExcelListed({ rfpId, excel, labels, before }: { rfpId: string; excel: ExcelBackSummary; labels: Map<string, string>; before: Map<string, BroughtBefore> }) {
  const groups = excelGroups(excel);
  const why = (item: Listed): ReactNode => (item.kind === "brought_before" ? <BroughtBeforeWords rfpId={rfpId} at={item.proposed_change_id ? before.get(item.proposed_change_id) : undefined} /> : LISTED_WORDS[item.kind]);
  return (
    <>
      {groups.before.length > 0 && <Group id="brought-back-before" title="Brought back before" items={groups.before} rfpId={rfpId} labels={labels} why={why} />}
      {groups.notBack.length > 0 && <Group id="not-brought-back" title="Not brought back" items={groups.notBack} rfpId={rfpId} labels={labels} why={why} />}
      {groups.other.length > 0 && <Group id="other-cells" title="Other cells to read" items={groups.other} rfpId={rfpId} labels={labels} why={why} />}
    </>
  );
}

/** Where an edit brought back before stands now: waiting on the earlier file's page, accepted, or rejected. */
function BroughtBeforeWords({ rfpId, at }: { rfpId: string; at: BroughtBefore | undefined }) {
  if (at?.decision === "accepted") return <>Brought back before and accepted. The answer already has these words.</>;
  if (at?.decision === "rejected") return <>Brought back before and rejected. To use these words, edit the answer in Signet.</>;
  if (at?.decision === "pending" && at.import_id) {
    return (
      <>
        Brought back before, {formatDateTime(at.uploaded_at ?? null)}. The change waits for review there.{" "}
        <TextLink inline href={`/rfps/${rfpId}/export/changes/${at.import_id}`}>
          Review it
        </TextLink>
      </>
    );
  }
  if (at?.decision === "pending") return <>These words are already proposed for this answer. They wait for review on the answer.</>;
  return <>{LISTED_WORDS.brought_before}</>;
}

function Group({ id, title, items, rfpId, labels, why }: { id: string; title: string; items: Listed[]; rfpId: string; labels: Map<string, string>; why: (item: Listed) => ReactNode }) {
  return (
    <Card id={id} title={title} meta={items.length} bodyClassName="flex flex-col gap-3 p-4">
      <ul className="flex flex-col gap-3">
        {items.map((item, i) => {
          const label = item.requirement_id ? labels.get(item.requirement_id) : undefined;
          return (
            <li key={`${item.sheet}!${item.cell}:${i}`} className="flex flex-col gap-1 border-l-2 border-border-strong pl-3 text-table">
              <span className="text-meta text-tertiary">
                {item.sheet} › {item.cell}
                {label && item.requirement_id && (
                  <>
                    {" · "}
                    <TextLink inline href={`/rfps/${rfpId}/drafting?requirement=${encodeURIComponent(item.requirement_id)}`}>
                      {label}
                    </TextLink>
                  </>
                )}
              </span>
              <span className="text-pretty">{why(item)}</span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
