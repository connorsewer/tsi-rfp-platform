"use client";

import { Node, mergeAttributes, textblockTypeInputRule } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { HardBreak } from "@tiptap/extension-hard-break";
import { NodeSelection } from "@tiptap/pm/state";
import { Bold, ChevronDown, Italic, List, ListOrdered, Redo2, Undo2 } from "lucide-react";
import { useLayoutEffect, useMemo, useRef } from "react";
import { exhibitFileUrl, type FigureInfo } from "@/lib/exhibits/read";
import { docToMd, mdToDoc, PARAGRAPH_STYLES, type AtomSplit, type ParagraphStyleId, type PMNode } from "@/lib/text/rich";
import { cn } from "@/lib/utils";
import { Tip } from "@/components/tsi/tip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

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
          title: "A graphic. Drag it, or select it and press Alt+↑ or Alt+↓, to move it; it can't be typed into.",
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
 * D-276. A heading inside an answer, level 1 or 2, stored as "# " or "## " (lib/text/rich.ts) and
 * printed in Word as TSI Heading 1 or 2. It draws as a paragraph, not an <h1>, so the page's own
 * headings keep their order. Typing "# " or "## " at the start of a line makes one too.
 */
const AnswerHeading = Node.create({
  name: "heading",
  group: "block",
  content: "inline*",
  defining: true,
  addAttributes: () => ({ level: { default: 1, parseHTML: (el) => (el.dataset.heading === "2" ? 2 : 1), renderHTML: (a) => ({ "data-heading": String(a.level) }) } }),
  parseHTML: () => [{ tag: "p[data-heading]", priority: 60 }],
  renderHTML: ({ HTMLAttributes }) => ["p", mergeAttributes(HTMLAttributes), 0],
  addKeyboardShortcuts() {
    return {
      "Mod-Alt-0": () => this.editor.commands.setParagraph(),
      "Mod-Alt-1": () => this.editor.commands.toggleNode("heading", "paragraph", { level: 1 }),
      "Mod-Alt-2": () => this.editor.commands.toggleNode("heading", "paragraph", { level: 2 }),
    };
  },
  addInputRules() {
    return [1, 2].map((level) => textblockTypeInputRule({ find: new RegExp(`^(#{${level}})\\s$`), type: this.type, getAttributes: { level } }));
  },
});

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
 * D-276. The style of the paragraph the cursor is in, as Word names a style: Body text, Heading 1 or
 * Heading 2, each with the Word style it prints in. A list line is body text in a list: inside a
 * list the headings are offered but can't be picked, and say why.
 */
function StyleMenu({ editor, current, inList, alt }: { editor: Editor; current: ParagraphStyleId; inList: boolean; alt: string }) {
  const label = PARAGRAPH_STYLES.find((p) => p.id === current)!.label;
  // After a pick the cursor goes back into the words; Esc or a click away returns to the menu's button.
  const picked = useRef(false);
  const pick = (id: string) => {
    picked.current = true;
    const chain = editor.chain().focus();
    if (id === "body") chain.setParagraph().run();
    else chain.setNode("heading", { level: id === "h1" ? 1 : 2 }).run();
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
                <span className={cn(p.id === "h1" && "text-body font-semibold", p.id === "h2" && "font-semibold")}>{p.label}</span>
                <span className="text-meta text-muted-foreground">{inList && p.id !== "body" ? "Not in a list: end the list first" : `${p.wordName} in Word`}</span>
              </span>
              <DropdownMenuShortcut className="mr-5 self-center">{`${alt}${i}`}</DropdownMenuShortcut>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      style: (e.isActive("heading", { level: 1 }) ? "h1" : e.isActive("heading", { level: 2 }) ? "h2" : "body") as ParagraphStyleId,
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
 * The one editor for answer and library text: bold, italic, two heading sizes, bulleted and numbered lists,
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
  className,
  contentClassName = "min-h-80",
}: {
  value: string;
  onChange: (md: string) => void;
  id?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  autoFocus?: boolean;
  /** Pieces of text that show as pills and stay whole: citation markers in answers. */
  atoms?: AtomSplit;
  /** An answer's graphics, which show as blocks that move but can't be typed into (D-233). */
  figures?: EditorFigures;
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
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [KIT, LineBreak, AnswerHeading, ...(atoms ? [Citation] : []), ...(figure ? [figure] : [])],
    content: mdToDoc(value, atoms, !!figure) as never,
    autofocus: autoFocus ? "end" : false,
    editorProps: {
      attributes: {
        ...(id ? { id } : {}),
        role: "textbox",
        "aria-multiline": "true",
        ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
        ...(ariaLabelledBy ? { "aria-labelledby": ariaLabelledBy } : {}),
        ...(ariaDescribedBy ? { "aria-describedby": ariaDescribedBy } : {}),
        class: cn("px-3 py-2 font-reading text-base leading-6 outline-none pointer-fine:text-reading", contentClassName),
      },
    },
    onUpdate: ({ editor: e }) => changed.current(docToMd(e.getJSON() as PMNode)),
  });

  return (
    <div
      data-slot="rich-text"
      className={cn(
        "flex w-full flex-col rounded-sm border border-input bg-surface font-sans text-body transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
        "[&_.ProseMirror_p+p]:mt-3 [&_.ProseMirror_ol]:my-2 [&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:pl-6 [&_.ProseMirror_ul]:my-2 [&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:pl-6 [&_.ProseMirror_li>p]:my-0 [&_.ProseMirror_li]:my-0.5 [&_.ProseMirror_strong]:font-semibold",
        "[&_.ProseMirror_p[data-heading]]:font-sans [&_.ProseMirror_p[data-heading]]:text-foreground [&_.ProseMirror_p[data-heading='1']]:text-title [&_.ProseMirror_p[data-heading='1']]:font-semibold [&_.ProseMirror_p[data-heading='2']]:text-title-sm [&_.ProseMirror_p[data-heading='2']]:font-semibold",
        className,
      )}
    >
      {editor ? <Toolbar editor={editor} /> : <div aria-hidden className="h-9 border-b border-border" />}
      <EditorContent editor={editor} />
    </div>
  );
}
