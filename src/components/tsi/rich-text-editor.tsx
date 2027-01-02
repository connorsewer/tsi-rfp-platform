"use client";

import { Extension, Mark, Node, mergeAttributes, textblockTypeInputRule } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { TableCell, TableHeader, TableKit } from "@tiptap/extension-table";
import { CellSelection } from "@tiptap/pm/tables";
import StarterKit from "@tiptap/starter-kit";
import { HardBreak } from "@tiptap/extension-hard-break";
import { ListItem } from "@tiptap/extension-list";
import { Plugin, PluginKey, Selection, TextSelection, type EditorState } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { Fragment, Slice } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PmNode } from "@tiptap/pm/model";
import { BetweenHorizontalEnd, BetweenHorizontalStart, BetweenVerticalEnd, BetweenVerticalStart, Bold, ChevronDown, Italic, List, ListOrdered, Redo2, Table2, SquareSplitHorizontal, TableCellsMerge, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { addPictureFiles, figureNode, missedLine, picturePaste, PictureTool, EditorPictureBox, type EditorFigures } from "@/components/exhibits/editor-pictures";
import { docToMd, headingLevel, keepsMerges, headingProblem, mdToDoc, headingStyle, paragraphStyle, type AtomSplit, type HeadingLevel, type ParagraphStyleId, type PMNode } from "@/lib/text/rich";
import { lookCss, paperLook, type PaperFormat } from "@/lib/export/styles/paper-look";
import { MARKED, markedId, RUN_CLASS, runCss, styledLook } from "@/components/tsi/style-looks";
import { CHARACTER_STYLES, characterStyle, type CharacterStyleId } from "@/lib/export/styles/offered";
import { StyleMenu } from "@/components/tsi/style-menu";
import { cn } from "@/lib/utils";
import { Tip } from "@/components/tsi/tip";
import { Citation } from "@/components/tsi/citation-node";
import { UNDO_TOAST_MS } from "@/components/shell/undo";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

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

const HEADLESS_TABLES = new PluginKey<DecorationSet>("headlessTables");

/**
 * D-278: a table with no header row reads its first column as the row names, so those cells are bold. The table
 * carries `data-headless` for that. A `table:not(:has(th))` rule would do the same, but the browser then restyles
 * the whole page on every key typed anywhere on it (lib/design/has-scope.test.ts).
 */
function headlessTableDecorations(doc: PmNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "table") return true;
    let header = false;
    node.descendants((cell) => {
      if (cell.type.name === "tableHeader") header = true;
      return !header;
    });
    if (!header) decorations.push(Decoration.node(pos, pos + node.nodeSize, { "data-headless": "" }));
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

const HeadlessTables = Extension.create({
  name: "headlessTables",
  addProseMirrorPlugins: () => [
    new Plugin<DecorationSet>({
      key: HEADLESS_TABLES,
      state: {
        init: (_, state) => headlessTableDecorations(state.doc),
        apply: (tr, old) => (tr.docChanged ? headlessTableDecorations(tr.doc) : old),
      },
      props: { decorations: (state) => HEADLESS_TABLES.getState(state) },
    }),
  ],
});

/** The reason of the mark the caret is in, so a tap or the keyboard reaches it as a hover does. */
function reasonAt(state: EditorState): string | null {
  const { from } = state.selection;
  const hit = MARKS.getState(state)?.find(from, from, (spec) => !!spec.reason)[0];
  return (hit?.spec.reason as string | undefined) ?? null;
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
const AnswerHeading = Node.create<{ paper: PaperFormat | null }>({
  name: "heading",
  group: "block",
  content: "inline*",
  defining: true,
  addOptions: () => ({ paper: null }),
  addAttributes: () => ({ level: { default: 1, parseHTML: (el) => pastedHeadingLevel(el) ?? 1, renderHTML: (a) => ({ "data-heading": String(a.level) }) } }),
  parseHTML: () => [
    { tag: "p", priority: 60, getAttrs: (el) => (pastedHeadingLevel(el) ? null : false) },
    ...["h1", "h2", "h3", "h4", "h5", "h6"].map((tag) => ({ tag })),
  ],
  renderHTML({ node, HTMLAttributes }) {
    return ["p", mergeAttributes(HTMLAttributes, paperAttrs(this.options.paper, headingStyle(headingLevel(Number(node.attrs.level))).word)), 0];
  },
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

/** D-653: on the paper, a paragraph's inline look as its TSI style prints (paper-look.ts). */
function paperAttrs(paper: PaperFormat | null, word: string): Record<string, string> {
  const look = paper && paperLook(word, paper);
  return look ? { style: lookCss(look) } : {};
}


/**
 * D-278, D-653. A paragraph in a marked style (Lead, Eyebrow, KPI and the rest), each printed in Word in
 * its TSI style. One node for every such style, so a new style needs no new node. A paragraph pasted
 * from Word in one of these styles comes in as it.
 */
const StyledParagraph = Node.create<{ paper: PaperFormat | null }>({
  name: "styled",
  group: "block",
  content: "inline*",
  defining: true,
  addOptions: () => ({ paper: null }),
  addAttributes: () => ({ style: { default: "lead", parseHTML: (el) => el.getAttribute("data-style"), renderHTML: () => ({}) } }),
  parseHTML: () => [
    { tag: "p[data-style]", priority: 60, getAttrs: (el) => (markedId(el.getAttribute("data-style") ?? undefined) ? null : false) },
    { tag: "p[data-lead]", priority: 60, attrs: { style: "lead" } },
    {
      tag: "p",
      priority: 60,
      getAttrs: (el) => {
        const word = MARKED.find((p) => new RegExp(`(?:^|\\s)${p.word}(?:\\s|$)`, "i").test(el.className));
        return word ? { style: word.id } : false;
      },
    },
  ],
  renderHTML({ node, HTMLAttributes }) {
    const style = markedId(String(node.attrs.style)) ?? "lead";
    return ["p", mergeAttributes(HTMLAttributes, { "data-style": style, class: styledLook(style) }, paperAttrs(this.options.paper, paragraphStyle(style).word)), 0];
  },
  addKeyboardShortcuts() {
    return { "Mod-Alt-4": () => this.editor.commands.toggleNode("styled", "paragraph", { style: "lead" }) };
  },
});

/**
 * D-653. Words in a TSI word style (Dark Blue, Light Blue), stored `[[run:<id>]]Words[[/run]]`. One
 * word style at a time: setting another replaces it. Words pasted from Word in one of these styles keep it.
 */
const WordStyle = Mark.create({
  name: "characterStyle",
  addAttributes: () => ({ id: { default: null, parseHTML: (el) => el.getAttribute("data-run"), renderHTML: () => ({}) } }),
  parseHTML: () => [
    { tag: "span[data-run]", getAttrs: (el) => (characterStyle(el.getAttribute("data-run") ?? "") ? null : false) },
    {
      tag: "span",
      getAttrs: (el) => {
        const c = CHARACTER_STYLES.find((cs) => new RegExp(`(?:^|\\s)${cs.word}(?:\\s|$)`, "i").test(el.className));
        return c ? { id: c.id } : false;
      },
    },
  ],
  renderHTML({ mark, HTMLAttributes }) {
    const id = characterStyle(String(mark.attrs.id))?.id;
    return ["span", mergeAttributes(HTMLAttributes, id ? { "data-run": id, class: RUN_CLASS, style: runCss(id) } : {}), 0];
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

/** A new table where the cursor is; from inside a list, after the whole list, as a picture goes (`putPictureAfter`). */
function addTable(editor: Editor): boolean {
  const { $to } = editor.state.selection;
  const chain = editor.chain().focus();
  if (editor.isActive("listItem")) chain.insertContentAt($to.after(1), { type: "paragraph" }).setTextSelection($to.after(1) + 1);
  return chain.insertTable({ rows: 3, cols: 2, withHeaderRow: false }).run();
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
 * What a paste into a cell brings: a paragraph for each heading, styled line and list line, which a cell can hold.
 * Left as they are, ProseMirror joins them into one line with no space between. A table or a figure is left alone.
 */
function pastedInCell(slice: Slice, state: EditorState): Slice {
  const { $from } = state.selection;
  const inCell = Array.from({ length: $from.depth }, (_, d) => $from.node(d + 1)).some((n) => n.type === state.schema.nodes.tableCell || n.type === state.schema.nodes.tableHeader);
  if (!inCell) return slice;
  const lines: PmNode[] = [];
  let other = false;
  slice.content.descendants((n) => {
    if (n.isTextblock) lines.push(state.schema.nodes.paragraph.create(null, n.content));
    else if (n.isInline || n.isAtom || n.type === state.schema.nodes.table) other = true;
    return !n.isTextblock;
  });
  return other || !lines.length ? slice : new Slice(Fragment.from(lines), Math.min(slice.openStart, 1), Math.min(slice.openEnd, 1));
}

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

/**
 * A list item holds what its stored line can (`ListItem` in lib/text/rich.ts): words, then lists under them.
 * With no more than that here, a table, picture or heading lands beside the list instead of being lost on Save.
 * Tiptap turns a line back to plain with the first type allowed after it, so that must be a paragraph.
 */
const AnswerListItem = ListItem.extend({ content: "paragraph (paragraph | list)*" });

/**
 * Backspace at the start of a heading or a styled line under a list joins its words to the last list line.
 * Tiptap's own list key would leave the heading below and put the cursor in the list, whose letters the next Backspace deletes.
 */
const JoinToList = Extension.create({
  name: "joinToList",
  priority: 1000,
  addKeyboardShortcuts() {
    const join = () =>
      this.editor.commands.first(({ commands }) => [
        () => commands.undoInputRule(),
        () =>
          commands.command(({ state, tr, dispatch }) => {
            const { $from, empty } = state.selection;
            const { heading, styled, bulletList, orderedList } = state.schema.nodes;
            if (!empty || $from.parentOffset > 0 || ($from.parent.type !== heading && $from.parent.type !== styled)) return false;
            const before = state.doc.resolve($from.before());
            const list = before.nodeBefore;
            const end = list && (list.type === bulletList || list.type === orderedList) ? Selection.findFrom(before, -1, true) : null;
            if (!end) return false;
            if (dispatch) {
              closeHistory(tr).delete($from.before(), $from.after()).insert(end.to, $from.parent.content);
              tr.setSelection(TextSelection.create(tr.doc, end.to)).scrollIntoView();
            }
            return true;
          }),
      ]);
    return { Backspace: join, "Mod-Backspace": join };
  },
});

const KIT = StarterKit.configure({
  listItem: false,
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
 * Deleting the table says so and can be undone. D-463: Merge cells or Split cell; never header into body.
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
    toast("Table deleted.", { duration: UNDO_TOAST_MS, action: { label: "Undo", onClick: () => editor.chain().focus().undo().run() } });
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

function Toolbar({ editor, pictures, sticky }: { editor: Editor; pictures?: { box: EditorPictureBox; onOpen: () => void }; sticky?: boolean }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      run: (e.isActive("characterStyle") ? (characterStyle(String(e.getAttributes("characterStyle").id))?.id ?? null) : null) as CharacterStyleId | null,
      selected: !e.state.selection.empty,
      style: (e.isActive("heading", { level: 1 }) ? "h1" : e.isActive("heading", { level: 2 }) ? "h2" : e.isActive("heading", { level: 3 }) ? "h3" : e.isActive("styled") ? (markedId(e.getAttributes("styled").style) ?? "body") : "body") as ParagraphStyleId,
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
    <div role="toolbar" aria-label="Formatting" className={cn("@container/toolbar flex flex-wrap items-center gap-x-0.5 gap-y-1 border-b border-border px-1.5 py-1", sticky && "sticky top-(--pin-top,0px) z-10 rounded-t-sm bg-surface font-sans text-body")}>
      <StyleMenu editor={editor} current={s.style} run={s.run} selected={s.selected} inList={s.bullets || s.numbers} alt={alt} />
      <span aria-hidden className="mx-1 hidden h-4 w-px bg-border @xs/toolbar:block" />
      <Tool editor={editor} label="Bold" keys={`${mod}B`} active={s.bold} onRun={() => chain().toggleBold().run()}>
        <Bold aria-hidden className="size-3.5" strokeWidth={2.5} />
      </Tool>
      <Tool editor={editor} label="Italic" keys={`${mod}I`} active={s.italic} onRun={() => chain().toggleItalic().run()}>
        <Italic aria-hidden className="size-3.5" />
      </Tool>
      <span aria-hidden className="mx-1 hidden h-4 w-px bg-border @xs/toolbar:block" />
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
        onRun={() => (s.table ? leaveTable(editor) : addTable(editor))}
      >
        <Table2 aria-hidden className="size-4" />
      </Tool>
      {pictures && <PictureTool editor={editor} box={pictures.box} onOpen={pictures.onOpen} />}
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
  paper = null,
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
  /** D-653: on the "As in Word" paper, the document's format: the words draw in the Style Template's looks and the toolbar stays in view. */
  paper?: PaperFormat | null;
}) {
  const changed = useRef(onChange);
  useLayoutEffect(() => {
    changed.current = onChange;
  });
  // D-459: the editor's pictures, the page's (refreshed with it) and each one added while it is open.
  const [box] = useState(() => (figures ? new EditorPictureBox(figures.rfpId, figures.figures, figures.add ?? null) : null));
  useLayoutEffect(() => {
    if (figures) box?.merge(figures.figures);
  });
  const [missed, setMissed] = useState(0);
  // The editor is made once; its picture block reads the box above.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const figure = useMemo(() => (box ? figureNode(box) : null), []);
  // D-459: a picture pasted or dropped alone goes in; pictures that came with words are counted on a line that stays.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const pasting = useMemo(() => picturePaste({ onFiles: box?.acts ? (files, pos) => { const e = box.editor(); if (e) void addPictureFiles(e, box, files, pos); } : null, onMissed: (n) => setMissed((m) => m + n) }), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const marked = useMemo(() => (marks?.length ? markExtension(marks) : null), []);
  const reasonId = useId();
  const pasted = useRef(false);
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [KIT, AnswerListItem, JoinToList, LineBreak, WordStyle, paper ? AnswerHeading.configure({ paper }) : AnswerHeading, paper ? StyledParagraph.configure({ paper }) : StyledParagraph, HeadingCheck, ...AnswerTables, HeadlessTables, ...(atoms ? [Citation] : []), ...(figure ? [figure] : []), pasting, ...(marked ? [marked] : [])],
    content: mdToDoc(value, atoms, !!figure) as never,
    autofocus: autoFocus ? "end" : false,
    editorProps: {
      // D-334: two or more paragraphs pasted before words keep the last one its own line; left open, it
      // would join the words after the cursor. One pasted paragraph (a phrase copied from Word) still goes in the line.
      transformPasted: (clip, view) => {
        const slice = pastedInCell(clip, view.state);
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
        class: cn("px-3 py-2 outline-none", !paper && "font-reading text-base leading-6 pointer-fine:text-reading", contentClassName),
      },
    },
    onPaste: () => {
      pasted.current = true;
    },
    onUpdate: ({ editor: e }) => {
      const doc = e.getJSON() as PMNode;
      const md = docToMd(doc);
      // D-463: a header-to-body merge (pasted, or by Header row) is redrawn split, as stored.
      if (!keepsMerges(doc, md)) {
        e.commands.setContent(mdToDoc(md, atoms, !!figure) as never, { emitUpdate: false });
        toast(`${pasted.current ? "Pasted the table. " : ""}A merged cell that joined the header row to the rows under it was split.`);
      }
      pasted.current = false;
      changed.current(md, headingProblem(doc));
    },
  });
  useLayoutEffect(() => {
    box?.attach(editor);
  });

  return (
    <div
      data-slot="rich-text"
      className={cn(
        "flex w-full flex-col rounded-sm border border-input bg-surface transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
        "[&_.ProseMirror_p+p]:mt-4 [&_.ProseMirror_ol]:my-2 [&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:pl-6 [&_.ProseMirror_ul]:my-2 [&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:pl-6 [&_.ProseMirror_li>p]:my-0 [&_.ProseMirror_li]:my-0.5 [&_.ProseMirror_strong]:font-semibold",
        // D-278: tables as the pages draw them, a cell's selection in the selection colour. The space above a table
        // is the table bar's, so the bar never covers words.
        "[&_.ProseMirror_table]:mt-11 [&_.ProseMirror_table]:mb-3 [&_.ProseMirror_table]:w-full [&_.ProseMirror_table]:border-collapse [&_.ProseMirror_table]:font-sans [&_.ProseMirror_table]:text-body [&_.ProseMirror_td]:border [&_.ProseMirror_td]:border-border [&_.ProseMirror_td]:px-2.5 [&_.ProseMirror_td]:py-1.5 [&_.ProseMirror_td]:align-top [&_.ProseMirror_th]:border [&_.ProseMirror_th]:border-border [&_.ProseMirror_th]:bg-surface-subtle [&_.ProseMirror_th]:px-2.5 [&_.ProseMirror_th]:py-1.5 [&_.ProseMirror_th]:text-left [&_.ProseMirror_th]:align-top [&_.ProseMirror_th]:font-semibold [&_.ProseMirror_.selectedCell]:bg-selection [&_.ProseMirror_.tableWrapper]:overflow-x-auto [&_.ProseMirror_[data-headless]_td:first-child]:font-semibold",
        // D-425: a heading that would not keep is marked with the error colour's wavy line.
        "[&_.ProseMirror_p[data-heading-problem]]:underline [&_.ProseMirror_p[data-heading-problem]]:decoration-gov-contradicts [&_.ProseMirror_p[data-heading-problem]]:decoration-wavy [&_.ProseMirror_p[data-heading-problem]]:underline-offset-4",
        "[&_.ProseMirror_p[data-heading]]:font-sans [&_.ProseMirror_p[data-heading]]:text-foreground [&_.ProseMirror_p[data-heading='1']]:text-title [&_.ProseMirror_p[data-heading='1']]:font-semibold [&_.ProseMirror_p[data-heading='2']]:text-title-sm [&_.ProseMirror_p[data-heading='2']]:font-semibold [&_.ProseMirror_p[data-heading='3']]:text-body [&_.ProseMirror_p[data-heading='3']]:font-semibold",
        !paper && "font-sans text-body",
        className,
      )}
    >
      {editor ? <Toolbar editor={editor} sticky={!!paper} pictures={box?.acts ? { box, onOpen: () => setMissed(0) } : undefined} /> : <div aria-hidden className="h-9 border-b border-border" />}
      {missed > 0 && (
        <div role="status" className="flex items-center gap-3 border-b border-border px-3 py-1.5 text-meta text-muted-foreground">
          <span className="min-w-0 flex-1">{missedLine(missed)}</span>
          <button type="button" onClick={() => setMissed(0)} className="shrink-0 rounded-xs px-1 text-foreground outline-none hover:underline focus-visible:focus-ring pointer-coarse:min-h-11">
            Dismiss
          </button>
        </div>
      )}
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
