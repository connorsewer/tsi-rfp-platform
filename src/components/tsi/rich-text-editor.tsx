"use client";

import { Node, mergeAttributes } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Bold, Italic, List, ListOrdered, Redo2, Undo2 } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { docToMd, mdToDoc, type AtomSplit, type PMNode } from "@/lib/text/rich";
import { cn } from "@/lib/utils";
import { Tip } from "@/components/tsi/tip";

/**
 * D-060. A citation marker in the Write editor: one pill that moves and deletes as a whole,
 * so a person can't break a marker by editing inside it (audit W-11).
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

/** Shift+Enter is the line break; ⌘↵ belongs to the page (save, record). */
const LineBreak = HardBreak.extend({
  addKeyboardShortcuts() {
    return { "Shift-Enter": () => this.editor.commands.setHardBreak() };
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

function Toolbar({ editor }: { editor: Editor }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      bullets: e.isActive("bulletList"),
      numbers: e.isActive("orderedList"),
      undo: e.can().undo(),
      redo: e.can().redo(),
    }),
  });
  const mod = isMac() ? "⌘" : "Ctrl+";
  const chain = () => editor.chain().focus();
  return (
    <div role="toolbar" aria-label="Formatting" className="flex items-center gap-0.5 border-b border-border px-1.5 py-1">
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
 * The one editor for answer and library text: bold, italic, bulleted and numbered lists,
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
  className?: string;
  contentClassName?: string;
}) {
  const changed = useRef(onChange);
  useLayoutEffect(() => {
    changed.current = onChange;
  });
  const editor = useEditor({
    immediatelyRender: false,
    extensions: atoms ? [KIT, LineBreak, Citation] : [KIT, LineBreak],
    content: mdToDoc(value, atoms) as never,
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
        className,
      )}
    >
      {editor ? <Toolbar editor={editor} /> : <div aria-hidden className="h-9 border-b border-border" />}
      <EditorContent editor={editor} />
    </div>
  );
}
