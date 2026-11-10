"use client";

import { Extension, Node, mergeAttributes, textblockTypeInputRule } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { TableCell, TableHeader, TableKit } from "@tiptap/extension-table";
import { CellSelection } from "@tiptap/pm/tables";
import StarterKit from "@tiptap/starter-kit";
import { HardBreak } from "@tiptap/extension-hard-break";
import { NodeSelection, Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Slice } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PmNode } from "@tiptap/pm/model";
import { BetweenHorizontalEnd, BetweenHorizontalStart, BetweenVerticalEnd, BetweenVerticalStart, Bold, ChevronDown, Italic, List, ListOrdered, Redo2, Table2, SquareSplitHorizontal, TableCellsMerge, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { useId, useLayoutEffect, useMemo, useRef } from "react";
import { exhibitFileUrl, type FigureInfo } from "@/lib/exhibits/read";
import { docToMd, headingLevel, keepsMerges, headingProblem, mdToDoc, PARAGRAPH_STYLES, type AtomSplit, type HeadingLevel, type ParagraphStyleId, type PMNode } from "@/lib/text/rich";
import { cn } from "@/lib/utils";
import { Tip } from "@/components/tsi/tip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/**
 * D-060. A citation marker in the Write editor: one pill that moves and deletes as a whole,
 * so a person can't break a marker by editing inside it.
 */
const Citation = Node.create({
  name: "citation",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ raw: { default: "" }, label: { default: "" } }),
  parseHTML: () => [{ tag: "span[data-citation]", getAttrs: (el) => ({ raw: (el as HTMLElement).dataset.raw ?? "", label: (el as HTMLElement).textContent ?? "" }) }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "span",
    mergeAttributes(HTMLAttributes, {
      "data-citation": "",
      "data-raw": node.attrs.raw,
      title: "Citation. It moves and deletes as one piece.",
      class:
        "mx-px inline-flex h-[18px] min-w-[18px] -translate-y-px items-center justify-center rounded-xs border border-border-strong bg-surface px-1 align-middle font-sans text-label-xs leading-none font-medium tabular-nums text-muted-foreground",
    }),
    node.attrs.label || "source",
  ],
  renderText: ({ node }) => node.attrs.raw,
});

/** Words the editor draws a mark over, as the page draws them in read mode: a check's verdict on a claim. */
export interface EditorMark {
  phrase: string;
  className: string;
  /** What the check found, shown on hover and under the editor while the caret is in the words. */
  reason?: string;
}

const MARKS = new PluginKey<DecorationSet>("marks");

/**
 * Each phrase wherever it still stands in a paragraph, matched without case and never overlapping.
 * A mark goes the moment its words change, so the writer sees the fix land.
 */
function markDecorations(doc: PmNode, marks: readonly EditorMark[]): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // The block's text with each character's place in the document; an atom (a citation) is one character.
    let text = "";
    const at: number[] = [];
    node.forEach((child, offset) => {
      const piece = child.isText ? (child.text ?? "") : "\uFFFC";
      for (let i = 0; i < piece.length; i++) at.push(pos + 1 + offset + (child.isText ? i : 0));
      text += piece;
    });
    // Lowered one character at a time, so a letter that lowers to two keeps every later place in step.
    const lower = Array.from(text, (ch) => (ch.toLowerCase().length === ch.length ? ch.toLowerCase() : ch)).join("");
    // As markPhrases draws the body: the earliest match wins, and on a tie the mark listed first.
    const hits: Array<{ from: number; to: number; order: number }> = [];
    marks.forEach((m, order) => {
      const needle = m.phrase.trim().toLowerCase();
      if (needle.length < 3) return;
      for (let from = lower.indexOf(needle); from >= 0; from = lower.indexOf(needle, from + needle.length)) hits.push({ from, to: from + needle.length, order });
    });
    hits.sort((a, b) => a.from - b.from || a.order - b.order);
    let cursor = 0;
    for (const { from, to, order } of hits) {
      if (from < cursor) continue;
      cursor = to;
      const m = marks[order];
      decorations.push(Decoration.inline(at[from], at[to - 1] + 1, { class: m.className, ...(m.reason ? { title: m.reason } : {}) }, { reason: m.reason }));
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

function markExtension(marks: readonly EditorMark[]) {
  return Extension.create({
    name: "checkMarks",
    addProseMirrorPlugins: () => [
      new Plugin<DecorationSet>({
        key: MARKS,
        state: {
          init: (_, state) => markDecorations(state.doc, marks),
          apply: (tr, old) => (tr.docChanged ? markDecorations(tr.doc, marks) : old),
        },
        props: { decorations: (state) => MARKS.getState(state) },
      }),
    ],
  });
}

const HEADING_CHECK = new PluginKey<DecorationSet>("headingCheck");

/**
 * D-425: a heading that would be stored as a line the reader takes for words is marked as soon as
 * it is set, with what to change on hover. Save refuses it with the same line (`headingProblem`).
 */
function headingCheckDecorations(doc: PmNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.forEach((node, pos) => {
    if (node.type.name !== "heading") return;
    const problem = headingProblem({ type: "doc", content: [node.toJSON() as PMNode] });
    if (!problem) return;
    decorations.push(Decoration.node(pos, pos + node.nodeSize, { "data-heading-problem": "" }));
    // The line sits under the heading itself, so a long answer still shows where the fix goes.
    decorations.push(Decoration.widget(pos + node.nodeSize, () => headingProblemLine(problem), { side: -1, key: `heading-problem:${problem}` }));
  });
  return DecorationSet.create(doc, decorations);
}

const SVG = "http://www.w3.org/2000/svg";

/** The refusal under a heading, drawn as FormError draws one: the error colour, its icon, then the words. */
function headingProblemLine(problem: string): HTMLElement {
  const line = document.createElement("p");
  line.contentEditable = "false";
  line.dataset.headingProblemLine = "";
  line.className = "my-1 flex items-start gap-1.5 font-sans text-meta text-pretty text-gov-contradicts select-none";
  const icon = document.createElementNS(SVG, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("fill", "none");
  icon.setAttribute("stroke", "currentColor");
  icon.setAttribute("stroke-width", "2");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("class", "mt-[0.2em] size-[1em] shrink-0");
  for (const [tag, attrs] of [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "m15 9-6 6" }], ["path", { d: "m9 9 6 6" }]] as const) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    icon.appendChild(el);
  }
  const words = document.createElement("span");
  words.className = "min-w-0";
  words.textContent = problem;
  line.append(icon, words);
  return line;
}

const HeadingCheck = Extension.create({
  name: "headingCheck",
  addProseMirrorPlugins: () => [
    new Plugin<DecorationSet>({
      key: HEADING_CHECK,
      state: {
        init: (_, state) => headingCheckDecorations(state.doc),
        apply: (tr, old) => (tr.docChanged ? headingCheckDecorations(tr.doc) : old),
      },
      props: { decorations: (state) => HEADING_CHECK.getState(state) },
    }),
  ],
});

/** The reason of the mark the caret is in, so a tap or the keyboard reaches it as a hover does. */
function reasonAt(state: EditorState): string | null {
  const { from } = state.selection;
  const hit = MARKS.getState(state)?.find(from, from, (spec) => !!spec.reason)[0];
  return (hit?.spec.reason as string | undefined) ?? null;
}

/** The RFP's graphics an answer can show, for the editor to draw (D-233). */
export interface EditorFigures {
  rfpId: string;
  figures: Record<string, FigureInfo>;
}

/**
 * D-233. A graphic in an answer, in the editor: a block that drags to another spot or deletes as
 * a whole, but can't be typed into. It shows the picture small with its name, so the picture
 * itself is alt="" beside it. With the graphic selected, Alt+↑ and Alt+↓ move it one block, the
 * keyboard's way to do what a drag does.
 */
function figureNode(f: EditorFigures) {
  return Node.create({
    name: "figure",
    group: "block",
    atom: true,
    selectable: true,
    draggable: true,
    addAttributes: () => ({ id: { default: "" } }),
    parseHTML: () => [{ tag: "div[data-figure]", getAttrs: (el) => ({ id: (el as HTMLElement).dataset.figure ?? "" }) }],
    renderHTML: ({ node }) => {
      const info = f.figures[String(node.attrs.id)];
      const name = info ? `Graphic · ${info.name}` : "A graphic";
      const shown = info?.on && info.image;
      return [
        "div",
        {
          "data-figure": node.attrs.id,
          contenteditable: "false",
          title: "A graphic. Drag it, or select it and press Alt+↑ or Alt+↓, to move it; it cannot be typed into.",
          class: "my-3 flex w-fit max-w-full cursor-grab items-center gap-3 rounded-sm border border-border bg-surface-raised p-1.5 pr-3 font-sans text-meta text-muted-foreground",
        },
        ...(shown ? [["img", { src: exhibitFileUrl(f.rfpId, info.exhibit_id, info.version_id), alt: "", class: "h-12 w-auto max-w-24 rounded-xs object-contain" }]] : []),
        ["span", { class: "min-w-0 break-words" }, info && !info.on ? `${name} (no longer on this RFP)` : name],
      ];
    },
    renderText: ({ node }) => `[[figure:${node.attrs.id}]]`,
    addKeyboardShortcuts() {
      const move = (way: -1 | 1) => () => {
        const { state, view } = this.editor;
        const sel = state.selection;
        if (!(sel instanceof NodeSelection) || sel.node.type.name !== "figure") return false;
        const $at = state.doc.resolve(sel.from);
        const next = $at.index() + way;
        // At the top or the bottom it stays where it is, and the key does nothing else.
        if ($at.depth !== 0 || next < 0 || next >= $at.parent.childCount) return true;
        const beside = $at.parent.child(next).nodeSize;
        const to = way < 0 ? sel.from - beside : sel.from + beside;
        const tr = state.tr.delete(sel.from, sel.to).insert(to, sel.node);
        view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, to)).scrollIntoView());
        return true;
      };
      return { "Alt-ArrowUp": move(-1), "Alt-ArrowDown": move(1) };
    },
  });
}

/**
 * D-334: the heading level of a pasted paragraph. Word puts its own Heading 1 to 9 on the clipboard as
 * <h1> to <h6> and a TSI Heading as a paragraph with the style's name as its class; web pages and
 * Google Docs use <h1> to <h6>. Anything deeper than 3 is a Heading 3.
 */
function pastedHeadingLevel(el: HTMLElement): HeadingLevel | null {
  const tag = /^H([1-6])$/.exec(el.tagName);
  if (tag) return headingLevel(Number(tag[1]));
  const own = Number(el.dataset.heading);
  if (own) return headingLevel(own);
  const word = /(?:^|\s)TSIHeading([1-9])(?:\s|$)/i.exec(el.className);
  return word ? headingLevel(Number(word[1])) : null;
}

/**
 * D-276. A heading inside an answer, level 1 to 3 (D-334), stored as "# ", "## " or "### "
 * (lib/text/rich.ts) and printed in Word as TSI Heading 1 to 3. It draws as a paragraph, not an <h1>,
 * so the page's own headings keep their order. Typing "# ", "## " or "### " at the start of a line
 * makes one too, and the shortcuts are Word's own (Ctrl+Alt+1 to 3).
 */
const AnswerHeading = Node.create({
  name: "heading",
  group: "block",
  content: "inline*",
  defining: true,
  addAttributes: () => ({ level: { default: 1, parseHTML: (el) => pastedHeadingLevel(el) ?? 1, renderHTML: (a) => ({ "data-heading": String(a.level) }) } }),
  parseHTML: () => [
    { tag: "p", priority: 60, getAttrs: (el) => (pastedHeadingLevel(el) ? null : false) },
    ...["h1", "h2", "h3", "h4", "h5", "h6"].map((tag) => ({ tag })),
  ],
  renderHTML: ({ HTMLAttributes }) => ["p", mergeAttributes(HTMLAttributes), 0],
  addKeyboardShortcuts() {
    return {
      "Mod-Alt-0": () => this.editor.commands.setParagraph(),
      "Mod-Alt-1": () => this.editor.commands.toggleNode("heading", "paragraph", { level: 1 }),
      "Mod-Alt-2": () => this.editor.commands.toggleNode("heading", "paragraph", { level: 2 }),
      "Mod-Alt-3": () => this.editor.commands.toggleNode("heading", "paragraph", { level: 3 }),
    };
  },
  addInputRules() {
    return [1, 2, 3].map((level) => textblockTypeInputRule({ find: new RegExp(`^(#{${level}})\\s$`), type: this.type, getAttributes: { level } }));
  },
});

/**
 * D-278. An answer's opening line, stored as "[[style:lead]] " (lib/text/rich.ts) and printed in Word
 * as TSI Lead: a step up from the body text. A paragraph pasted from Word in TSI Lead comes in as one.
 */
const AnswerLead = Node.create({
  name: "lead",
  group: "block",
  content: "inline*",
  defining: true,
  parseHTML: () => [
    { tag: "p[data-lead]", priority: 60 },
    { tag: "p", priority: 60, getAttrs: (el) => (/(?:^|\s)TSILead(?:\s|$)/i.test(el.className) ? null : false) },
  ],
  renderHTML: ({ HTMLAttributes }) => ["p", mergeAttributes(HTMLAttributes, { "data-lead": "" }), 0],
  addKeyboardShortcuts() {
    return { "Mod-Alt-4": () => this.editor.commands.toggleNode("lead", "paragraph") };
  },
});

/** The cell the cursor is in, as a depth on its path, or null outside a table. */
function tableDepth(editor: Editor): number | null {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === "table") return d;
  return null;
}

/** Out of the table the cursor is in, to the line after it (a new one when a block other than words follows). */
function leaveTable(editor: Editor): boolean {
  const d = tableDepth(editor);
  if (d === null) return false;
  const after = editor.state.selection.$from.after(d);
  const next = editor.state.doc.nodeAt(after);
  const chain = editor.chain().focus();
  if (!next || next.type.name !== "paragraph") chain.insertContentAt(after, { type: "paragraph" });
  return chain.setTextSelection(after + 1).scrollIntoView().run();
}

/**
 * D-278. Tables in an answer: no column resizing (the stored form has no widths), and a cell holds
 * lines of words, so a list or a table pasted into one comes in as its words. Tab moves to the next
 * cell and adds a row from the last one; Esc leaves the table.
 */
const AnswerTables = [
  TableKit.configure({ table: { resizable: false, allowTableNodeSelection: false }, tableCell: false, tableHeader: false }).extend({
    addKeyboardShortcuts() {
      return { Escape: () => leaveTable(this.editor as Editor) };
    },
  }),
  TableCell.extend({ content: "paragraph+" }),
  TableHeader.extend({ content: "paragraph+" }),
];

/**
 * D-280: Shift+Enter starts a new paragraph, as Enter does: TSI's Word styles are paragraph styles,
 * so there is no line break inside one. A pasted line break still reads; it prints as a paragraph.
 * ⌘↵ belongs to the page (save, record).
 */
const LineBreak = HardBreak.extend({
  addKeyboardShortcuts() {
    return {
      "Shift-Enter": () =>
        this.editor.commands.first(({ commands }) => [() => commands.splitListItem("listItem"), () => commands.liftEmptyBlock(), () => commands.splitBlock()]),
    };
  },
});

const KIT = StarterKit.configure({
  hardBreak: false,
  heading: false,
  blockquote: false,
  code: false,
  codeBlock: false,
  horizontalRule: false,
  strike: false,
  link: false,
  underline: false,
});

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

function Tool({ editor, label, keys, active, onRun, children }: { editor: Editor; label: string; keys: string; active?: boolean; onRun: () => void; children: React.ReactNode }) {
  return (
    <Tip text={`${label} (${keys})`}><button
      type="button"
      aria-label={`${label} (${keys})`}
      aria-pressed={active === undefined ? undefined : active}
      disabled={!editor.isEditable}
      // Keep the selection in the text while clicking.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onRun}
      className={cn(
        "grid size-7 place-items-center rounded-xs text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring disabled:opacity-50",
        active && "bg-selection text-foreground",
      )}
    >
      {children}
    </button></Tip>
  );
}

/**
 * D-276. The style of the paragraph the cursor is in, as Word names a style: Body text, Heading 1 to
 * 3 (D-334) or Lead, each with the Word style it prints in. A line under them says the headings stay
 * out of the table of contents, so a writer can use them inside an answer. A list line is body text in a list:
 * inside a list the headings are offered but cannot be picked, and say why.
 */
function StyleMenu({ editor, current, inList, alt }: { editor: Editor; current: ParagraphStyleId; inList: boolean; alt: string }) {
  const label = PARAGRAPH_STYLES.find((p) => p.id === current)!.label;
  // After a pick the cursor goes back into the words; Esc or a click away returns to the menu's button.
  const picked = useRef(false);
  const pick = (id: string) => {
    picked.current = true;
    const chain = editor.chain().focus();
    if (id === "body") chain.setParagraph().run();
    else if (id === "lead") chain.setNode("lead").run();
    else chain.setNode("heading", { level: Number(id.slice(1)) }).run();
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Style: ${label}`}
        disabled={!editor.isEditable}
        className="flex h-7 w-28 items-center justify-between gap-1 rounded-xs px-2 text-meta text-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring disabled:opacity-50"
      >
        {label}
        <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-56" finalFocus={() => {
          const back = !picked.current;
          picked.current = false;
          return back;
        }}>
        <DropdownMenuRadioGroup value={current} onValueChange={(v) => pick(String(v))}>
          {PARAGRAPH_STYLES.map((p, i) => (
            <DropdownMenuRadioItem key={p.id} value={p.id} closeOnClick disabled={inList && p.id !== "body"} className="items-start py-1.5">
              <span className="flex flex-col">
                <span className={cn(p.id === "h1" && "text-body font-semibold", (p.id === "h2" || p.id === "h3") && "font-semibold", p.id === "lead" && "text-body")}>{p.label}</span>
                <span className="text-meta text-muted-foreground">{inList && p.id !== "body" ? "Not in a list: end the list first" : p.id === "lead" ? `A larger first line. ${p.wordName} in Word` : `${p.wordName} in Word`}</span>
              </span>
              <DropdownMenuShortcut className="mr-5 self-center">{`${alt}${i}`}</DropdownMenuShortcut>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <p className="border-t border-divider px-2 pt-1.5 pb-1 text-meta text-muted-foreground">Headings stay out of the table of contents.</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A table bar button: words, an icon named by `label`, or (D-463) an icon with a short `name` beside it
 * on a wide screen. On a touch screen each is a 44 px press (DESIGN.md).
 */
function BarButton({ onRun, pressed, label, name, children }: { onRun: () => void; pressed?: boolean; label?: string; name?: string; children: React.ReactNode }) {
  const button = (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onRun}
      className={cn(
        "h-7 shrink-0 rounded-xs text-meta text-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring pointer-coarse:h-11",
        label && !name && "grid w-7 place-items-center text-muted-foreground hover:text-foreground pointer-coarse:w-11",
        label && name && "flex min-w-7 items-center justify-center gap-1 px-1.5 max-sm:px-0 pointer-coarse:min-w-11",
        !label && "px-2",
        pressed && "bg-selection",
      )}
    >
      {children}
      {name && <span className="max-sm:hidden">{name}</span>}
    </button>
  );
  return label ? <Tip text={label}>{button}</Tip> : button;
}

/**
 * D-278. What a table takes, shown in the space kept above it while the cursor is in it: rows and
 * columns either side, the header row on or off, and a Delete menu, the whole table last and apart.
 * Deleting the table says so and can be undone. D-463: one button merges the selected cells, or splits
 * the merged cell the cursor is in; a merge never joins the header row to the rows under it.
 */
function TableBar({ editor }: { editor: Editor }) {
  const header = useEditorState({ editor, selector: ({ editor: e }) => {
    const d = tableDepth(e);
    const first = d === null ? null : e.state.selection.$from.node(d).firstChild;
    return !!first?.childCount && Array.from({ length: first.childCount }, (_, i) => first.child(i).type.name).every((t) => t === "tableHeader");
  } });
  const merged = useEditorState({ editor, selector: ({ editor: e }) => !(e.state.selection instanceof CellSelection) && e.can().splitCell() });
  const chain = () => editor.chain().focus();
  const mergeOrSplit = () => {
    const sel = editor.state.selection;
    if (merged) return void chain().splitCell().run();
    if (!(sel instanceof CellSelection)) return void toast("Drag across the cells you want to merge, then press Merge cells.");
    const rows = new Set<number>();
    sel.forEachCell((_, pos) => rows.add(editor.state.doc.resolve(pos).index(sel.$anchorCell.depth - 1)));
    if (header && rows.has(0) && rows.size > 1) return void toast("Merge cells in the header row or in the rows under it, not both.");
    chain().mergeCells().run();
    toast("Cells merged. The words from each cell stay, one after the other.", { duration: 10_000, action: { label: "Undo", onClick: () => editor.chain().focus().undo().run() } });
  };
  const anchor = () => {
    const d = tableDepth(editor);
    if (d === null) return null;
    const dom = editor.view.nodeDOM(editor.state.selection.$from.before(d)) as HTMLElement | null;
    const el = dom?.querySelector?.("table") ?? dom;
    return el ? { getBoundingClientRect: () => el.getBoundingClientRect(), getClientRects: () => el.getClientRects() } : null;
  };
  const remove = () => {
    chain().deleteTable().run();
    toast("Table deleted.", { duration: 10_000, action: { label: "Undo", onClick: () => editor.chain().focus().undo().run() } });
  };
  return (
    <BubbleMenu
      editor={editor}
      pluginKey="answerTable"
      shouldShow={({ editor: e }) => e.isEditable && e.isActive("table")}
      getReferencedVirtualElement={anchor}
      options={{ placement: "top-start", offset: 6, flip: false, shift: { padding: 8 } }}
      className="z-20"
    >
      {/* D-463: the bar's groups (rows and columns, cells, header and delete) wrap as groups when it does not fit. */}
      <div role="toolbar" aria-label="Table" className="flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-0.5 rounded-sm border border-border bg-surface p-0.5 shadow-overlay pointer-coarse:gap-2">
        <div className="flex items-center gap-0.5 pointer-coarse:gap-2">
          <BarButton label="Add a row above" onRun={() => chain().addRowBefore().run()}>
            <BetweenHorizontalStart aria-hidden className="size-4" />
          </BarButton>
          <BarButton label="Add a row below" onRun={() => chain().addRowAfter().run()}>
            <BetweenHorizontalEnd aria-hidden className="size-4" />
          </BarButton>
          <BarButton label="Add a column to the left" onRun={() => chain().addColumnBefore().run()}>
            <BetweenVerticalStart aria-hidden className="size-4" />
          </BarButton>
          <BarButton label="Add a column to the right" onRun={() => chain().addColumnAfter().run()}>
            <BetweenVerticalEnd aria-hidden className="size-4" />
          </BarButton>
        </div>
        <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border pointer-coarse:hidden" />
        <BarButton label={merged ? "Split cell" : "Merge cells"} name={merged ? "Split" : "Merge"} onRun={mergeOrSplit}>
          {merged ? <SquareSplitHorizontal aria-hidden className="size-4 text-muted-foreground" /> : <TableCellsMerge aria-hidden className="size-4 text-muted-foreground" />}
        </BarButton>
        <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border pointer-coarse:hidden" />
        <div className="flex items-center gap-0.5 pointer-coarse:gap-2">
          <BarButton pressed={header} onRun={() => chain().toggleHeaderRow().run()}>Header row</BarButton>
          <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border pointer-coarse:hidden" />
          <DropdownMenu>
            <DropdownMenuTrigger className="flex h-7 shrink-0 items-center gap-1 rounded-xs px-2 text-meta text-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring pointer-coarse:h-11">
              Delete
              <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-auto min-w-44">
              <DropdownMenuItem onClick={() => chain().deleteRow().run()}>Delete this row</DropdownMenuItem>
              <DropdownMenuItem onClick={() => chain().deleteColumn().run()}>Delete this column</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={remove}>Delete the whole table</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </BubbleMenu>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      style: (e.isActive("heading", { level: 1 }) ? "h1" : e.isActive("heading", { level: 2 }) ? "h2" : e.isActive("heading", { level: 3 }) ? "h3" : e.isActive("lead") ? "lead" : "body") as ParagraphStyleId,
      table: e.isActive("table"),
      bullets: e.isActive("bulletList"),
      numbers: e.isActive("orderedList"),
      undo: e.can().undo(),
      redo: e.can().redo(),
    }),
  });
  const mod = isMac() ? "⌘" : "Ctrl+";
  const alt = isMac() ? "⌘⌥" : "Ctrl+Alt+";
  const chain = () => editor.chain().focus();
  return (
    <div role="toolbar" aria-label="Formatting" className="flex items-center gap-0.5 border-b border-border px-1.5 py-1">
      <StyleMenu editor={editor} current={s.style} inList={s.bullets || s.numbers} alt={alt} />
      <span aria-hidden className="mx-1 h-4 w-px bg-border" />
      <Tool editor={editor} label="Bold" keys={`${mod}B`} active={s.bold} onRun={() => chain().toggleBold().run()}>
        <Bold aria-hidden className="size-3.5" strokeWidth={2.5} />
      </Tool>
      <Tool editor={editor} label="Italic" keys={`${mod}I`} active={s.italic} onRun={() => chain().toggleItalic().run()}>
        <Italic aria-hidden className="size-3.5" />
      </Tool>
      <span aria-hidden className="mx-1 h-4 w-px bg-border" />
      <Tool editor={editor} label="Bulleted list" keys={`${mod}Shift+8`} active={s.bullets} onRun={() => chain().toggleBulletList().run()}>
        <List aria-hidden className="size-4" />
      </Tool>
      <Tool editor={editor} label="Numbered list" keys={`${mod}Shift+7`} active={s.numbers} onRun={() => chain().toggleOrderedList().run()}>
        <ListOrdered aria-hidden className="size-4" />
      </Tool>
      <Tool
        editor={editor}
        label={s.table ? "Leave the table. Tab moves to the next cell" : "Table, two columns by three rows"}
        keys={s.table ? "Esc" : "Tab between cells"}
        active={s.table}
        onRun={() => (s.table ? leaveTable(editor) : chain().insertTable({ rows: 3, cols: 2, withHeaderRow: false }).run())}
      >
        <Table2 aria-hidden className="size-4" />
      </Tool>
      <span className="flex-1" />
      {(s.undo || s.redo) && (
        <>
          <Tool editor={editor} label="Undo" keys={`${mod}Z`} onRun={() => chain().undo().run()}>
            <Undo2 aria-hidden className="size-3.5" />
          </Tool>
          <Tool editor={editor} label="Redo" keys={`${mod}Shift+Z`} onRun={() => chain().redo().run()}>
            <Redo2 aria-hidden className="size-3.5" />
          </Tool>
        </>
      )}
    </div>
  );
}

/**
 * The one editor for answer and library text: bold, italic, two heading sizes, a Lead, bulleted and numbered lists, tables,
 * stored as plain text with light marks (lib/text/rich.ts). `onChange` only fires once a
 * person changes something, so opening and closing never writes a new version.
 */
export function RichTextEditor({
  value,
  onChange,
  id,
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  autoFocus,
  atoms,
  figures,
  marks,
  className,
  contentClassName = "min-h-80",
}: {
  value: string;
  /** The stored words, and the line that says why a heading would not keep (D-425): a Save refuses while it is set. */
  onChange: (md: string, headingProblem: string | null) => void;
  id?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  autoFocus?: boolean;
  /** Pieces of text that show as pills and stay whole: citation markers in answers. */
  atoms?: AtomSplit;
  /** An answer's graphics, which show as blocks that move but can't be typed into (D-233). */
  figures?: EditorFigures;
  /** Words to mark while editing, with what was found in them. */
  marks?: readonly EditorMark[];
  className?: string;
  contentClassName?: string;
}) {
  const changed = useRef(onChange);
  useLayoutEffect(() => {
    changed.current = onChange;
  });
  // The editor is made once, so its graphics are the ones it opened with.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const figure = useMemo(() => (figures ? figureNode(figures) : null), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const marked = useMemo(() => (marks?.length ? markExtension(marks) : null), []);
  const reasonId = useId();
  const pasted = useRef(false);
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [KIT, LineBreak, AnswerHeading, AnswerLead, HeadingCheck, ...AnswerTables, ...(atoms ? [Citation] : []), ...(figure ? [figure] : []), ...(marked ? [marked] : [])],
    content: mdToDoc(value, atoms, !!figure) as never,
    autofocus: autoFocus ? "end" : false,
    editorProps: {
      // D-334: two or more paragraphs pasted before words keep the last one its own line; left open, it
      // would join the words after the cursor. One pasted paragraph (a phrase copied from Word) still goes in the line.
      transformPasted: (slice, view) => {
        const { $to } = view.state.selection;
        const wordsAfter = $to.parentOffset < $to.parent.content.size;
        return wordsAfter && slice.content.childCount > 1 && slice.openEnd > 0 ? new Slice(slice.content, slice.openStart, 0) : slice;
      },
      attributes: {
        ...(id ? { id } : {}),
        role: "textbox",
        "aria-multiline": "true",
        ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
        ...(ariaLabelledBy ? { "aria-labelledby": ariaLabelledBy } : {}),
        ...(ariaDescribedBy || marked ? { "aria-describedby": [ariaDescribedBy, marked ? reasonId : null].filter(Boolean).join(" ") } : {}),
        class: cn("px-3 py-2 font-reading text-base leading-6 outline-none pointer-fine:text-reading", contentClassName),
      },
    },
    onPaste: () => {
      pasted.current = true;
    },
    onUpdate: ({ editor: e }) => {
      const doc = e.getJSON() as PMNode;
      const md = docToMd(doc);
      // D-463: a table keeps its merged cells, but one that joins the header row to the rows under it (pasted, or
      // made by turning Header row on) is redrawn split, as it is stored.
      if (!keepsMerges(doc, md)) {
        e.commands.setContent(mdToDoc(md, atoms, !!figure) as never, { emitUpdate: false });
        toast(`${pasted.current ? "Pasted the table. " : ""}A merged cell that joined the header row to the rows under it was split.`);
      }
      pasted.current = false;
      changed.current(md, headingProblem(doc));
    },
  });

  return (
    <div
      data-slot="rich-text"
      className={cn(
        "flex w-full flex-col rounded-sm border border-input bg-surface font-sans text-body transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
        "[&_.ProseMirror_p+p]:mt-4 [&_.ProseMirror_ol]:my-2 [&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:pl-6 [&_.ProseMirror_ul]:my-2 [&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:pl-6 [&_.ProseMirror_li>p]:my-0 [&_.ProseMirror_li]:my-0.5 [&_.ProseMirror_strong]:font-semibold",
        // D-278: tables as the pages draw them, a cell's selection in the selection colour. The space above a table
        // is the table bar's, so the bar never covers words.
        "[&_.ProseMirror_table]:mt-11 [&_.ProseMirror_table]:mb-3 [&_.ProseMirror_table]:w-full [&_.ProseMirror_table]:border-collapse [&_.ProseMirror_table]:font-sans [&_.ProseMirror_table]:text-body [&_.ProseMirror_td]:border [&_.ProseMirror_td]:border-border [&_.ProseMirror_td]:px-2.5 [&_.ProseMirror_td]:py-1.5 [&_.ProseMirror_td]:align-top [&_.ProseMirror_th]:border [&_.ProseMirror_th]:border-border [&_.ProseMirror_th]:bg-surface-subtle [&_.ProseMirror_th]:px-2.5 [&_.ProseMirror_th]:py-1.5 [&_.ProseMirror_th]:text-left [&_.ProseMirror_th]:align-top [&_.ProseMirror_th]:font-semibold [&_.ProseMirror_.selectedCell]:bg-selection [&_.ProseMirror_.tableWrapper]:overflow-x-auto [&_.ProseMirror_table:not(:has(th))_td:first-child]:font-semibold",
        "[&_.ProseMirror_p[data-lead]]:text-title [&_.ProseMirror_p[data-lead]]:font-sans [&_.ProseMirror_p[data-lead]]:text-foreground",
        // D-425: a heading that would not keep is marked with the error colour's wavy line.
        "[&_.ProseMirror_p[data-heading-problem]]:underline [&_.ProseMirror_p[data-heading-problem]]:decoration-gov-contradicts [&_.ProseMirror_p[data-heading-problem]]:decoration-wavy [&_.ProseMirror_p[data-heading-problem]]:underline-offset-4",
        "[&_.ProseMirror_p[data-heading]]:font-sans [&_.ProseMirror_p[data-heading]]:text-foreground [&_.ProseMirror_p[data-heading='1']]:text-title [&_.ProseMirror_p[data-heading='1']]:font-semibold [&_.ProseMirror_p[data-heading='2']]:text-title-sm [&_.ProseMirror_p[data-heading='2']]:font-semibold [&_.ProseMirror_p[data-heading='3']]:text-body [&_.ProseMirror_p[data-heading='3']]:font-semibold",
        className,
      )}
    >
      {editor ? <Toolbar editor={editor} /> : <div aria-hidden className="h-9 border-b border-border" />}
      {editor && <TableBar editor={editor} />}
      <EditorContent editor={editor} />
      {marked && <MarkReason id={reasonId} editor={editor} />}
    </div>
  );
}

/** Under the text, what the check found in the words the caret is in; nothing while it is elsewhere. */
function MarkReason({ id, editor }: { id: string; editor: Editor | null }) {
  const reason = useEditorState({ editor, selector: ({ editor: e }) => (e ? reasonAt(e.state) : null) });
  return (
    <p id={id} aria-live="polite" className="border-t border-divider px-3 py-1.5 text-meta text-pretty text-muted-foreground empty:hidden">
      {reason}
    </p>
  );
}
