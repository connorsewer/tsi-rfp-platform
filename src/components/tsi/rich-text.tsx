import { Fragment, type ReactNode } from "react";
import { AnswerFigure } from "@/components/exhibits/figure-slot";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { headingStyle, paragraphStyle, parseBlocks, parseInline, rfpBlocks, type ListBlock, type TableBlock } from "@/lib/text/rich";
import { rowSlots } from "@/lib/text/table-spans";
import { RUN_CLASS, runVars, styledLook } from "./style-looks";
import { PaperParagraph } from "./paper";
import { cn } from "@/lib/utils";

/**
 * D-060. Answer and library text as it reads: bold, italic and lists from the light marks in
 * the stored text (lib/text/rich.ts). `leaf` renders each run of plain words, so a page can
 * still turn citation markers into pills or mark a flagged phrase inside them.
 */
export type Leaf = (text: string, key: string) => ReactNode;

const plain: Leaf = (t) => t;

export function RichInline({ text, leaf = plain }: { text: string; leaf?: Leaf }) {
  return (
    <>
      {parseInline(text).map((s, i) => {
        const words = leaf(s.text, String(i));
        // D-653: a word style's colour around the words, inside their bold and italic.
        const inner = s.run ? (
          <span data-run={s.run} style={runVars(s.run)} className={RUN_CLASS}>
            {words}
          </span>
        ) : (
          words
        );
        if (s.bold && s.italic)
          return (
            <strong key={i} className="font-semibold">
              <em>{inner}</em>
            </strong>
          );
        if (s.bold)
          return (
            <strong key={i} className="font-semibold">
              {inner}
            </strong>
          );
        if (s.italic) return <em key={i}>{inner}</em>;
        return <Fragment key={i}>{inner}</Fragment>;
      })}
    </>
  );
}

function RichList({ list, leaf }: { list: ListBlock; leaf?: Leaf }) {
  const Tag = list.ordered ? "ol" : "ul";
  return (
    <Tag start={list.ordered && list.start !== 1 ? list.start : undefined} className={cn("flex flex-col gap-1 pl-6", list.ordered ? "list-decimal" : "list-disc")}>
      {list.items.map((it, i) => (
        <li key={i} className="pl-0.5">
          <RichInline text={it.text} leaf={leaf} />
          {it.children.map((c, j) => (
            <div key={j} className="mt-1">
              <RichList list={c} leaf={leaf} />
            </div>
          ))}
        </li>
      ))}
    </Tag>
  );
}

/** D-278. A table in an answer: the header row when it has one, otherwise a label column in bold. */
function RichTable({ table, leaf, className }: { table: TableBlock; leaf?: Leaf; className?: string }) {
  const slots = rowSlots(table).map((r) => r.filter((s) => s.kind === "cell"));
  const head = table.header ? slots[0] : null;
  const rows = table.header ? slots.slice(1) : slots;
  const labels = !table.header && table.rows.some((r) => r.length > 1);
  const span = (s: (typeof slots)[number][number]) => ({ colSpan: s.across > 1 ? s.across : undefined, rowSpan: s.down > 1 ? s.down : undefined });
  return (
    <Table frameClassName={className} className="font-sans text-body">
      {head && (
        <TableHeader>
          <TableRow>
            {head.map((s) => (
              <TableHead key={s.col} {...span(s)} className="h-auto py-1.5 align-top text-body font-semibold whitespace-pre-wrap text-foreground">
                <RichInline text={s.text} leaf={leaf} />
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
      )}
      <TableBody>
        {rows.map((row, r) => (
          <TableRow key={r}>
            {row.map((s) => (
              <TableCell key={s.col} top {...span(s)} className={cn("whitespace-pre-wrap", labels && s.col === 0 && "font-semibold")}>
                <RichInline text={s.text} leaf={leaf} />
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/**
 * D-407. An RFP row's words with the buyer's tables it holds drawn as tables; the words between them
 * keep the file's lines (D-350) and get `className`.
 */
export function RfpWords({ text, className }: { text: string; className?: string }) {
  return (
    <>
      {rfpBlocks(text).map((b, i) =>
        b.type === "table" ? (
          <RichTable key={i} table={b} className="max-w-measure" />
        ) : (
          <p key={i} className={className}>
            {b.text}
          </p>
        ),
      )}
    </>
  );
}

/**
 * Paragraphs, headings (D-276), Leads and tables (D-278), lists and the graphics placed in an answer
 * (D-233). `paragraph` replaces the default `<p>` for pages that do more with a paragraph; it gets the paragraph's text
 * and renders it itself. A graphic reads the RFP's graphics from the page (`FiguresProvider`).
 */
export function RichBlocks({ text, leaf, paragraph, blockClassName = "mb-4 last:mb-0" }: { text: string; leaf?: Leaf; paragraph?: (text: string, key: string) => ReactNode; blockClassName?: string }) {
  return (
    <>
      {parseBlocks(text).map((b, i) =>
        b.type === "figure" ? (
          <div key={i} className={blockClassName}>
            <AnswerFigure id={b.id} />
          </div>
        ) : b.type === "table" ? (
          <RichTable key={i} table={b} leaf={leaf} className={blockClassName} />
        ) : b.type === "styled" ? (
          // D-278, D-653: a paragraph in an offered style; the paper draws each as the template does.
          <PaperParagraph key={i} word={paragraphStyle(b.style).word} data-style={b.style} className={cn(styledLook(b.style), blockClassName)}>
            <RichInline text={b.text} leaf={leaf} />
          </PaperParagraph>
        ) : b.type === "heading" ? (
          // D-276: a heading inside the text. A paragraph, not an <h1>, so the page's own headings keep their order.
          <PaperParagraph key={i} word={headingStyle(b.level).word} data-heading={b.level} className={cn("font-sans font-semibold text-foreground", b.level === 1 ? "text-title" : b.level === 2 ? "text-title-sm" : "text-body", blockClassName)}>
            <RichInline text={b.text} leaf={leaf} />
          </PaperParagraph>
        ) : b.type === "p" ? (
          paragraph ? (
            <Fragment key={i}>{paragraph(b.text, String(i))}</Fragment>
          ) : (
            <p key={i} className={cn("whitespace-pre-wrap", blockClassName)}>
              <RichInline text={b.text} leaf={leaf} />
            </p>
          )
        ) : (
          <div key={i} className={blockClassName}>
            <RichList list={b} leaf={leaf} />
          </div>
        ),
      )}
    </>
  );
}
