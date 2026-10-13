import type { Page } from "@playwright/test";

/**
 * What a page breaks with when its pane is narrow (Ask docked beside it, the live page beside Ask at
 * full size, a phone). Read inside the browser, over the main landmark and the right dock:
 *
 * - "page": the main landmark scrolls sideways.
 * - "sideways": a table frame scrolls sideways. DESIGN.md Tables: a table drops columns to fit its
 *   pane, and scrolls sideways only when the person widened it on purpose (`data-wide` on the frame).
 * - "spill": words paint past the edge of the box that holds them, over whatever sits beside it (a
 *   date that won't wrap, lying over the next column's pill).
 * - "cut": words cut off at an edge with no ellipsis to say there is more.
 * - "cell": something in a table cell lies outside the cell.
 *
 * Truncation with an ellipsis is fine, so is a box that scrolls on purpose (a code block, a field, a
 * row of chips that scrolls), and so is anything inside `[data-overflow-ok]`.
 */
export type BreakKind = "page" | "sideways" | "spill" | "cut" | "cell";
export type Break = { kind: BreakKind; where: string; text: string; by: number };

export async function findBreaks(page: Page): Promise<Break[]> {
  return page.evaluate(() => {
    const out: { kind: "page" | "sideways" | "spill" | "cut" | "cell"; where: string; text: string; by: number }[] = [];
    // Half a pixel of rounding either way, and the width of a space that ends a wrapped line.
    const slack = 2;
    const roots = [document.getElementById("main"), document.querySelector("[data-dock]")].filter((r): r is HTMLElement => !!r);
    const rootOf = (el: Element) => roots.find((r) => r.contains(el)) ?? null;
    const where = (el: Element) => {
      const root = rootOf(el);
      const parts: string[] = [];
      for (let n: Element | null = el; n && n !== root && parts.length < 4; n = n.parentElement) {
        const slot = n.getAttribute("data-slot");
        const label = n.getAttribute("aria-label");
        parts.unshift(`${n.tagName.toLowerCase()}${slot ? `[${slot}]` : ""}${label ? `"${label.slice(0, 40)}"` : ""}`);
      }
      return `${root?.id ? `#${root.id}` : "dock"} ${parts.join(" > ")}`;
    };
    const clips = (cs: CSSStyleDeclaration) => cs.overflowX !== "visible";
    const scrolls = (cs: CSSStyleDeclaration) => cs.overflowX === "auto" || cs.overflowX === "scroll";
    // overflow: clip may paint a little past the edge (overflow-clip-margin), room for a focus ring.
    const reach = (cs: CSSStyleDeclaration) => (cs.overflowX === "clip" ? parseFloat(cs.getPropertyValue("overflow-clip-margin")) || 0 : 0);
    // Hidden from sight on purpose: sr-only text, a hidden form input, anything not shown.
    const unseen = (el: Element) => {
      const root = rootOf(el);
      for (let n: Element | null = el; n && n !== root; n = n.parentElement) {
        if (n.hasAttribute("data-overflow-ok") || n.hasAttribute("hidden")) return true;
        const cs = getComputedStyle(n);
        if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0" || cs.position === "fixed" || cs.clipPath.startsWith("inset(50%")) return true;
        if (cs.position === "absolute" && n.getBoundingClientRect().width <= 1) return true;
      }
      return false;
    };
    const inline = (el: Element) => {
      const d = getComputedStyle(el).display;
      return d === "inline" || d === "contents";
    };

    for (const root of roots) {
      if (root.id === "main" && root.scrollWidth > root.clientWidth + slack) out.push({ kind: "page", where: "#main", text: "", by: root.scrollWidth - root.clientWidth });
      for (const frame of Array.from(root.querySelectorAll<HTMLElement>('[data-slot="table-container"]'))) {
        if (frame.closest("[data-wide]") || frame.clientWidth === 0 || unseen(frame)) continue;
        const by = frame.scrollWidth - frame.clientWidth;
        if (by > slack) out.push({ kind: "sideways", where: where(frame), text: frame.querySelector("table")?.getAttribute("aria-label") ?? "", by });
      }

      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const seen = new Set<Element>();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent?.trim();
        const parent = node.parentElement;
        if (!text || !parent || seen.has(parent) || unseen(parent)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        let rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
        if (rects.length === 0) continue;
        // Wrapped words: measure word by word, since the space that ends each line hangs past the edge and paints nothing.
        if (rects.length > 1) {
          const words: DOMRect[] = [];
          for (const m of (node.textContent ?? "").matchAll(/\S+/g)) {
            range.setStart(node, m.index!);
            range.setEnd(node, m.index! + m[0].length);
            words.push(...Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0));
          }
          if (words.length) rects = words;
        }
        let left = Math.min(...rects.map((r) => r.left));
        let right = Math.max(...rects.map((r) => r.right));
        const inked = right - left;
        // The box the words lay out in: the nearest ancestor that isn't inline.
        let box: Element = parent;
        while (box !== root && inline(box)) box = box.parentElement!;
        // What of the words can be seen, after every box that clips them; and the first that cuts them short.
        let cutBy: Element | null = null;
        for (let n: Element | null = parent; n && n !== root.parentElement; n = n.parentElement) {
          const cs = getComputedStyle(n);
          if (!clips(cs)) continue;
          const r = n.getBoundingClientRect();
          const m = reach(cs);
          if (right > r.right + m + slack || left < r.left - m - slack) {
            // An ellipsis says there is more only on the box's own line (a block inside it is cut bare), and a
            // line clamp only on a -webkit-box (on a flex box it is a bare cut).
            const said = (cs.textOverflow === "ellipsis" && box === n) || (cs.getPropertyValue("-webkit-line-clamp") !== "none" && cs.display === "-webkit-box");
            if (!cutBy && !scrolls(cs) && !said) cutBy = n;
            right = Math.min(right, r.right + m);
            left = Math.max(left, r.left - m);
          }
        }
        const b = box.getBoundingClientRect();
        const past = Math.max(right - b.right, b.left - left);
        // Two more pixels for a glyph that overhangs its own advance.
        if (past > slack + 2) {
          seen.add(parent);
          out.push({ kind: "spill", where: where(box), text: text.slice(0, 60), by: Math.round(past) });
        } else if (cutBy && right - left < inked - slack - 2) {
          seen.add(parent);
          out.push({ kind: "cut", where: where(cutBy), text: text.slice(0, 60), by: Math.round(inked - (right - left)) });
        }
      }

      for (const cell of Array.from(root.querySelectorAll<HTMLElement>("td, th"))) {
        if (cell.clientWidth === 0 || unseen(cell)) continue;
        const cs = getComputedStyle(cell);
        if (clips(cs) && reach(cs) <= 4) continue;
        const c = cell.getBoundingClientRect();
        for (const child of Array.from(cell.querySelectorAll<HTMLElement>("*"))) {
          if (unseen(child)) continue;
          const r = child.getBoundingClientRect();
          if (r.width === 0) continue;
          const past = Math.max(r.right - c.right, c.left - r.left);
          if (past > slack) {
            out.push({ kind: "cell", where: where(child), text: (child.innerText || "").trim().slice(0, 60), by: Math.round(past) });
            break;
          }
        }
      }
    }
    return out;
  });
}
