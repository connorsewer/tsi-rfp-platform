import { matches, parseKeys, worksWhileTyping, type Chord, type KeyLike } from "./chord";

/**
 * D-100. Who gets a key. One order everywhere:
 *   1. the focused control (Enter on a button, arrows in a radio group, typing in a field),
 *      because it handles the key on the element before the keymap sees it;
 *   2. the open overlay: a dialog, sheet or menu takes every key, and only bindings inside it run;
 *   3. Ask, while focus is in its panel (WO-ask step 1 item 7): its keys first, and the page's and
 *      its regions' stand down, so Esc in Ask stops the turn and never closes something on the page;
 *   4. the region that holds focus (a form, a list), innermost first;
 *   5. the page;
 *   6. everywhere (the shell), which still runs from inside Ask.
 * Single keys never run in a text field, and inside a form only the form's own single keys run,
 * so a stray J can't carry the person away from half-made choices. ⌘ chords and Esc still do.
 * Inside one layer the binding mounted last wins. A binding that returns false passes the key on.
 */
export type Layer = "global" | "page" | "region" | "ask";

/** The part of an element the resolver needs, so tests can stand in for the DOM. */
export interface Node {
  contains(other: Node | null): boolean;
}

export interface BindingSpec<N extends Node = Node> {
  keys: string;
  layer: Layer;
  /**
   * The element the binding belongs to. A region or Ask binding runs only while focus is inside it;
   * a page binding with one (a form's numbered choices) runs page-wide and also from inside that
   * form. An overlay's bindings live inside it.
   */
  within?: N | null;
  order: number;
  enabled?: boolean;
}

export interface Context<N extends Node = Node> {
  /** The topmost open dialog, sheet or menu, if any. */
  overlay: N | null;
  focus: N | null;
  /** Focus is in a text field or rich-text editor. */
  typing: boolean;
  /** The form that holds focus, if any: single page keys wait until focus leaves it. */
  form?: N | null;
  /** The chords of a sequence already pressed ("g" of "g t"). */
  prefix: Chord[];
}

const LAYER_RANK: Record<Layer, number> = { ask: 3, region: 2, page: 1, global: 0 };

/** Every enabled binding the key could run, best first. `full` means the sequence is complete; otherwise it is a prefix. */
export function candidates<N extends Node, B extends BindingSpec<N>>(e: KeyLike, bindings: B[], ctx: Context<N>): Array<{ binding: B; full: boolean }> {
  const out: Array<{ binding: B; full: boolean; depth: number }> = [];
  // The Ask panel that holds focus, if any: an Ask binding marks it even while that binding is off.
  const ask = bindings.find((b) => b.layer === "ask" && b.within?.contains(ctx.focus))?.within ?? null;
  for (const b of bindings) {
    if (b.enabled === false) continue;
    const seq = parseKeys(b.keys);
    const at = ctx.prefix.length;
    if (at >= seq.length) continue;
    if (!ctx.prefix.every((c, i) => same(c, seq[i]))) continue;
    const chord = seq[at];
    if (!matches(e, chord)) continue;
    if (ctx.typing && !worksWhileTyping(chord)) continue;
    if (ctx.form && !worksWhileTyping(chord) && !(b.within && (ctx.form.contains(b.within) || b.within.contains(ctx.form)))) continue;
    // An open overlay owns the keyboard: only what's inside it runs.
    if (ctx.overlay && !(b.within && ctx.overlay.contains(b.within))) continue;
    if ((b.layer === "region" || b.layer === "ask") && !(b.within && b.within.contains(ctx.focus))) continue;
    // Inside Ask only Ask's own keys and the shell's run.
    if (ask && b.layer !== "global" && !(b.within && ask.contains(b.within))) continue;
    out.push({ binding: b, full: at === seq.length - 1, depth: depthOf(b, bindings) });
  }
  return out
    .sort((a, b) => LAYER_RANK[b.binding.layer] - LAYER_RANK[a.binding.layer] || b.depth - a.depth || b.binding.order - a.binding.order)
    .map(({ binding, full }) => ({ binding, full }));
}

function same(a: Chord, b: Chord) {
  return a.key === b.key && a.mod === b.mod && a.shift === b.shift && a.alt === b.alt;
}

/** How many other regions contain this one: an inner region outranks the region around it. */
function depthOf<N extends Node>(b: BindingSpec<N>, all: BindingSpec<N>[]): number {
  if (b.layer !== "region" || !b.within) return 0;
  let d = 0;
  const seen = new Set<N>();
  for (const o of all) {
    if (o.layer !== "region" || !o.within || o.within === b.within || seen.has(o.within)) continue;
    if (o.within.contains(b.within)) {
      seen.add(o.within);
      d += 1;
    }
  }
  return d;
}
