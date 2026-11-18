"use client";

import { Extension, Node } from "@tiptap/core";
import type { Editor } from "@tiptap/react";
import { NodeSelection, Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ImagePlus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Tip } from "@/components/tsi/tip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { exhibitFileUrl, type FigureInfo } from "@/lib/exhibits/read";
import { cn } from "@/lib/utils";
import { pastedPictures } from "@/lib/exhibits/pasted-pictures";
import { PictureChoice } from "./picture-choice";

export { missedLine } from "@/lib/exhibits/pasted-pictures";

/**
 * D-233 and D-459: pictures in the answer editor. A picture is one of the RFP's exhibits, shown in the
 * answer by its `[[figure:<exhibit_id>]]` line, so the editor only ever holds that line; the bytes stay
 * the exhibit's. A picture goes in with Picture on the toolbar, or by pasting or dropping one picture
 * file, and lands after the paragraph the cursor is in. A paste from Word that carries words and
 * pictures together brings the words; the browser cannot read Word's pictures from it, so a line
 * says how many did not come in. The edit's save checks every picture new to the answer
 * (`figuresRefusal`), the same rules Put a picture in holds.
 */

/**
 * The page's own acts for a picture added in the editor, handed down bound to the RFP, so the editor
 * itself names no act and a page without them (an expert's link, the Document view) adds none.
 */
export interface PictureActs {
  upload: (form: FormData) => Promise<{ ok: true; info: FigureInfo } | { ok: false; message: string }>;
  takeOff: (exhibitId: string) => Promise<{ ok: boolean; message: string }>;
}

/** The RFP's pictures an answer's editor can show, and with `add` put in. */
export interface EditorFigures {
  rfpId: string;
  figures: Record<string, FigureInfo>;
  add?: PictureActs;
}

/**
 * One editor's pictures: the page's (refreshed with it), each one added while it is open, and the
 * editor itself once made, for a paste or drop to put a picture in. Made once per editor.
 */
export class EditorPictureBox {
  private readonly map: Record<string, FigureInfo>;
  private made: Editor | null = null;
  constructor(readonly rfpId: string, figures: Record<string, FigureInfo>, readonly acts: PictureActs | null) {
    this.map = { ...figures };
  }
  get = (id: string): FigureInfo | undefined => this.map[id];
  all = (): FigureInfo[] => Object.values(this.map);
  add = (info: FigureInfo) => void (this.map[info.exhibit_id] = info);
  merge = (figures: Record<string, FigureInfo>) => void Object.assign(this.map, figures);
  attach = (editor: Editor | null) => void (this.made = editor);
  editor = () => this.made;
}

const ONLY = new Set(["image/png", "image/jpeg"]);

/** The figure line's block: drags, deletes whole, can't be typed into; Alt+↑ and Alt+↓ move it once selected. */
export function figureNode(box: EditorPictureBox) {
  return Node.create({
    name: "figure",
    group: "block",
    atom: true,
    selectable: true,
    draggable: true,
    // The id reads from data-figure only, as text: Tiptap's own reading would take an `id` attribute and turn digits into a number.
    addAttributes: () => ({ id: { default: "", parseHTML: (el) => el.dataset.figure ?? "", rendered: false } }),
    parseHTML: () => [{ tag: "div[data-figure]" }],
    renderHTML: ({ node }) => {
      const info = box.get(String(node.attrs.id));
      const name = info ? `Picture · ${info.name}` : "A picture";
      const shown = info?.on && info.image;
      return [
        "div",
        {
          "data-figure": node.attrs.id,
          contenteditable: "false",
          title: "A picture. Drag it, or select it and press Alt+↑ or Alt+↓, to move it; it cannot be typed into.",
          class: "my-3 flex w-fit max-w-full cursor-grab items-center gap-3 rounded-sm border border-border bg-surface-raised p-1.5 pr-3 font-sans text-meta text-muted-foreground",
        },
        ...(shown ? [["img", { src: exhibitFileUrl(box.rfpId, info.exhibit_id, info.version_id), alt: "", class: "h-12 w-auto max-w-24 rounded-xs object-contain" }]] : []),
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

/** The ids of the pictures the editor holds now. */
function idsIn(editor: Editor): Set<string> {
  const out = new Set<string>();
  editor.state.doc.forEach((n) => {
    if (n.type.name === "figure") out.add(String(n.attrs.id));
  });
  return out;
}

/** Puts a picture after the paragraph (or list or table) at `pos`, the cursor's when not given. */
export function putPictureAfter(editor: Editor, id: string, pos?: number) {
  const at = pos ?? editor.state.selection.to;
  const $at = editor.state.doc.resolve(Math.min(at, editor.state.doc.content.size));
  const end = $at.depth === 0 ? $at.pos : $at.after(1);
  editor.chain().focus().insertContentAt(end, { type: "figure", attrs: { id } }).run();
}

function takePictureOut(editor: Editor, id: string) {
  let at: { from: number; to: number } | null = null;
  editor.state.doc.forEach((n, offset) => {
    if (n.type.name === "figure" && n.attrs.id === id) at = { from: offset, to: offset + n.nodeSize };
  });
  if (at) editor.chain().deleteRange(at).run();
}

/**
 * Uploads picture files as the RFP's exhibits and puts each in after the paragraph at `pos`. Each
 * says "Added to Exhibits." with Undo, which takes it out of the editor and off the RFP.
 */
export async function addPictureFiles(editor: Editor, box: EditorPictureBox, files: File[], pos?: number) {
  const acts = box.acts;
  if (!acts) return;
  for (const f of files) {
    if (!ONLY.has(f.type)) {
      toast.error(`${f.name} is not a PNG or JPEG. Save it as a PNG and add that.`);
      continue;
    }
    const form = new FormData();
    // A picture copied from the screen comes as "image.png"; the Exhibits list reads better with a real name.
    form.append("file", f.name === "image.png" ? new File([f], "Pasted picture.png", { type: f.type }) : f);
    const r = await acts.upload(form);
    if (!r.ok) {
      toast.error(r.message);
      continue;
    }
    box.add(r.info);
    putPictureAfter(editor, r.info.exhibit_id, pos);
    toast("Added to Exhibits.", {
      duration: 10_000,
      // The editor's save bar sits at the bottom of the page; the notice stays clear of it.
      position: "top-center",
      action: {
        label: "Undo",
        onClick: () => {
          takePictureOut(editor, r.info.exhibit_id);
          void acts.takeOff(r.info.exhibit_id).then((u) => {
            if (!u.ok) toast.error(u.message);
          });
        },
      },
    });
  }
}

/** Pasted HTML without its pictures, and without the paragraphs that held only a picture. */
function withoutPictures(html: string): string {
  if (!/<img\b/i.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const img of Array.from(doc.querySelectorAll("img"))) {
    const block = img.closest("p, div, li, figure");
    img.remove();
    if (block && !block.textContent?.replace(/\u00a0/g, " ").trim() && !block.querySelector("img")) block.remove();
  }
  return doc.body.innerHTML;
}

/**
 * Paste and drop: one picture file alone goes in as a picture (`onFiles`); pictures that came with
 * words are counted (`onMissed`) and the words come in as usual. With pictures off, either says so.
 */
export function picturePaste(on: { onFiles: ((files: File[], pos?: number) => void) | null; onMissed: (n: number) => void }) {
  const read = (data: DataTransfer | null) => (data ? pastedPictures({ files: Array.from(data.files), html: data.getData("text/html"), text: data.getData("text/plain") }) : { files: [], missed: 0 });
  const take = (got: { files: File[]; missed: number }, pos?: number) => {
    if (!on.onFiles) {
      if (got.files.length || got.missed) toast("Pictures cannot go in here.");
      return got.files.length > 0;
    }
    if (got.files.length) {
      on.onFiles(got.files, pos);
      return true;
    }
    if (got.missed) on.onMissed(got.missed);
    return false;
  };
  return Extension.create({
    name: "picturePaste",
    addProseMirrorPlugins: () => [
      new Plugin({
        key: new PluginKey("picturePaste"),
        props: {
          // Word's pictures cannot come in, so their paragraphs would come in empty: leave those out with them.
          transformPastedHTML: withoutPictures,
          handlePaste: (_view, event) => take(read(event.clipboardData)),
          handleDrop: (view: EditorView, event, _slice, moved) => {
            if (moved) return false;
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
            return take(read(event.dataTransfer), at);
          },
        },
      }),
    ],
  });
}

/**
 * D-459: Picture on the editor's toolbar. Choose one of the RFP's pictures or upload one; it goes in
 * after the paragraph the cursor is in, and is saved with the edit.
 */
export function PictureTool({ editor, box, onOpen }: { editor: Editor; box: EditorPictureBox; onOpen: () => void }) {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState<number | null>(null);
  const inIt = open ? idsIn(editor) : new Set<string>();
  const pictures = box.all().filter((f) => f.on && f.image && !inIt.has(f.exhibit_id));
  const close = () => {
    setOpen(false);
    setPick(null);
    setFile(null);
    setError(null);
  };
  const putIn = async () => {
    if (!pick && !file) return setError("Choose a picture first.");
    if (file) {
      setBusy(true);
      await addPictureFiles(editor, box, [file], pos ?? undefined);
      setBusy(false);
    } else putPictureAfter(editor, pick!, pos ?? undefined);
    close();
  };
  return (
    <>
      <Tip text="Picture">
        <button
          type="button"
          aria-label="Picture"
          disabled={!editor.isEditable}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setPos(editor.state.selection.to);
            onOpen();
            setOpen(true);
          }}
          className={cn(
            "relative flex h-7 shrink-0 items-center gap-1 rounded-xs px-1.5 text-meta text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring disabled:opacity-50",
            // A 44 px target for a finger, the button drawn the same size.
            "pointer-coarse:after:absolute pointer-coarse:after:-inset-2 pointer-coarse:after:content-['']",
          )}
        >
          <ImagePlus aria-hidden className="size-4" />
          <span className="hidden @md/toolbar:inline">Picture</span>
        </button>
      </Tip>
      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <DialogContent className="max-h-[85vh] sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Put a picture in</DialogTitle>
            <DialogDescription>It goes after this paragraph.</DialogDescription>
          </DialogHeader>
          <PictureChoice
            rfpId={box.rfpId}
            pictures={pictures}
            pick={pick}
            file={file}
            onPick={(id) => {
              setPick(id);
              setFile(null);
              setError(null);
            }}
            onFile={(f) => {
              setFile(f);
              if (f) setPick(null);
              setError(null);
            }}
          />
          {error && (
            <p role="alert" className="text-table text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button pending={busy} onClick={() => void putIn()}>
              Put it in
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
