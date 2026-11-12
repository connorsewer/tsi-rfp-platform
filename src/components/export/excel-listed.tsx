import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { LISTED_WORDS, type ExcelBackSummary } from "@/lib/export/excel-back";

/**
 * D-505. What an Excel copy brought back that is not a proposed change: each cell, where it is,
 * and why. Nothing here reaches the final file, which is always made again from the buyer's
 * original and the approved answers.
 */
export function ExcelListed({ rfpId, excel, labels }: { rfpId: string; excel: ExcelBackSummary; labels: Map<string, string> }) {
  if (!excel.items.length) return null;
  return (
    <Card id="not-brought-back" title="Not brought back" meta={excel.items.length} bodyClassName="flex flex-col gap-3 p-4">
      <ul className="flex flex-col gap-3">
        {excel.items.map((item, i) => {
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
