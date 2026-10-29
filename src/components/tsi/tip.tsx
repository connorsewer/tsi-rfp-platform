import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from "react";
import { TipTooltip } from "./tip-tooltip";

/**
 * The words a control or a state carries beyond its label, in the shared tooltip
 * rather than the browser's `title` (which never shows on keyboard focus and can't be styled).
 * Wraps one element that takes props and a ref; with no `text` it is just that element. A
 * truncated cell keeps its `title` with its own words (DESIGN.md), so it doesn't need this.
 *
 * A button or a link can carry a tooltip alone: it takes focus. A `plain` element (a chip, a
 * span, a cell, a header) can't, so its words also sit inside it, visually hidden, for a screen
 * reader; a pointer still gets the tooltip. It never gets a tabIndex to make it reachable. When the
 * tip only repeats the element's own words (a clipped title), the hidden copy is left out so they are read once.
 * `describes` keeps those words out of the element's name and makes them its description instead:
 * for a column header, whose name a screen reader repeats on every cell. A header with a usual
 * value is the one exception: it takes a Tab stop (table.tsx), since the tooltip is its only key.
 *
 * Not a client module: on a server page the element is still an element here, so the hidden words
 * go in before it crosses to the client, where it arrives as a reference that can't be read.
 */
export function Tip({
  text,
  plain = false,
  describes = false,
  side = "top",
  children,
}: {
  text: ReactNode;
  plain?: boolean;
  describes?: boolean;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactElement<{ children?: ReactNode; "aria-describedby"?: string }>;
}) {
  const id = useId();
  if (text === null || text === undefined || text === false || text === "") return children;
  const trigger =
    describes && isValidElement(children)
      ? cloneElement(
          children,
          { "aria-describedby": id },
          <>
            {children.props.children}
            <span id={id} aria-hidden className="sr-only">
              {text}
            </span>
          </>,
        )
      : plain && isValidElement(children) && !saysAlready(children.props.children, text)
      ? cloneElement(
          children,
          undefined,
          <>
            {children.props.children}
            <span className="sr-only"> ({text})</span>
          </>,
        )
      : children;
  return (
    <TipTooltip text={text} side={side}>
      {trigger}
    </TipTooltip>
  );
}

function saysAlready(shown: ReactNode, text: ReactNode): boolean {
  return typeof shown === "string" && typeof text === "string" && shown.trim() === text.trim();
}
