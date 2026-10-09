import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { TipTooltip } from "./tip-tooltip";

/**
 * Design audit B17: the words a control or a state carries beyond its label, in the shared tooltip
 * rather than the browser's `title` (which never shows on keyboard focus and can't be styled).
 * Wraps one element that takes props and a ref; with no `text` it is just that element. A
 * truncated cell keeps its `title` with its own words (DESIGN.md), so it doesn't need this.
 *
 * A button or a link can carry a tooltip alone: it takes focus. A `plain` element (a chip, a
 * span, a cell, a header) can't, so its words also sit inside it, visually hidden, for a screen
 * reader; a pointer still gets the tooltip. It never gets a tabIndex to make it reachable.
 *
 * Not a client module: on a server page the element is still an element here, so the hidden words
 * go in before it crosses to the client, where it arrives as a reference that can't be read.
 */
export function Tip({ text, plain = false, side = "top", children }: { text: ReactNode; plain?: boolean; side?: "top" | "bottom" | "left" | "right"; children: ReactElement<{ children?: ReactNode }> }) {
  if (text === null || text === undefined || text === false || text === "") return children;
  const trigger =
    plain && isValidElement(children)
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
