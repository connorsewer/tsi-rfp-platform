import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { LISTED_WORDS, type ExcelBackSummary, type ExcelListed as Listed } from "@/lib/export/excel-back";
import { excelGroups } from "@/lib/export/upload-lines";

/**
 * D-505. What an Excel copy brought back that is not a proposed change, in the two groups the count
 * line names: answers not brought back, and other cells to read. Each line is the cell's place, then
 * why. Nothing here reaches the final file, which is always made again from the buyer's original
 * and the approved answers.
 */
export function ExcelListed({ rfpId, excel, labels }: { rfpId: string; excel: ExcelBackSummary; labels: Map<string, string> }) {
  const { notBack, other } = excelGroups(excel);
  return (
    <>
      {notBack.length > 0 && <Group id="not-brought-back" title="Not brought back" items={notBack} rfpId={rfpId} labels={labels} />}
      {other.length > 0 && <Group id="other-cells" title="Other cells to read" items={other} rfpId={rfpId} labels={labels} />}
    </>
  );
}

function Group({ id, title, items, rfpId, labels }: { id: string; title: string; items: Listed[]; rfpId: string; labels: Map<string, string> }) {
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
              <span className="text-pretty">{LISTED_WORDS[item.kind]}</span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
