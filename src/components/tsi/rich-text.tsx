import { Fragment, type ReactNode } from "react";
import { AnswerFigure } from "@/components/exhibits/figure-slot";
import { parseBlocks, parseInline, type ListBlock } from "@/lib/text/rich";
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
        const inner = leaf(s.text, String(i));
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

/**
 * Paragraphs, headings (D-276), lists and the graphics placed in an answer (D-233). `paragraph` replaces the default
 * `<p>` for pages that do more with a paragraph (the Library's tables); it gets the paragraph's text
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
        ) : b.type === "heading" ? (
          // D-276: a heading inside the text. A paragraph, not an <h1>, so the page's own headings keep their order.
          <p key={i} data-heading={b.level} className={cn("font-sans font-semibold text-foreground", b.level === 1 ? "text-title" : "text-title-sm", blockClassName)}>
            <RichInline text={b.text} leaf={leaf} />
          </p>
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
