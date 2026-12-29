"use client";

import { Radio } from "@base-ui/react/radio";
import { Check, ChevronDown, X } from "lucide-react";
import { useRef, useState, type CSSProperties } from "react";
import type { Editor } from "@tiptap/react";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { RadioGroup } from "@/components/ui/radio-group";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { CHARACTER_STYLES, STYLE_GROUPS, WORD_STYLE_GROUP, wordName, type CharacterStyleId } from "@/lib/export/styles/offered";
import { paperLook, templateColour, type PaperFormat } from "@/lib/export/styles/paper-look";
import { PARAGRAPH_STYLES, type ParagraphStyleId } from "@/lib/text/rich";
import { cn } from "@/lib/utils";
import { useDragSheet } from "./drag-sheet";
import { markedId, RUN_CLASS, runVars, styledLook } from "./style-looks";
import { usePhone } from "./use-phone";

/**
 * D-276, D-653. The style of the paragraph the cursor is in, as the TSI Style Template names it, from the
 * offered list (lib/export/styles/offered.ts), in its groups, one line each drawn in its own look; the
 * label and the check follow the cursor. A list line is body text in a list: inside a list the other
 * styles are offered but cannot be picked. A line under them says the headings stay out of the table
 * of contents, so a writer can use them inside an answer. D-653: the last group, Selected words, sets
 * or takes off a word style (Dark blue, Light blue) on the selected words; its check follows the cursor.
 */
export function StyleMenu({ editor, current, run, selected, inList, alt }: { editor: Editor; current: ParagraphStyleId; run: CharacterStyleId | null; selected: boolean; inList: boolean; alt: string }) {
  const label = PARAGRAPH_STYLES.find((p) => p.id === current)!.label;
  const phone = usePhone();
  // After a pick the cursor goes back into the words; Esc or a click away returns to the menu's button.
  const picked = useRef(false);
  const pick = (id: string) => {
    picked.current = true;
    const chain = editor.chain().focus();
    const marked = markedId(id);
    if (id === "body") chain.setParagraph().run();
    else if (marked) chain.setNode("styled", { style: marked }).run();
    else chain.setNode("heading", { level: Number(id.slice(1)) }).run();
  };
  const pickRun = (id: CharacterStyleId) => {
    picked.current = true;
    const chain = editor.chain().focus();
    // With no words selected, the cursor is inside coloured words: the change is for all of them.
    // With words selected, only those words change.
    if (run === id) (selected ? chain : chain.extendMarkRange("characterStyle")).unsetMark("characterStyle").run();
    else chain.setMark("characterStyle", { id }).run();
  };
  if (phone) return <StyleSheet editor={editor} current={current} label={label} inList={inList} pick={pick} run={run} selected={selected} pickRun={pickRun} />;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Style: ${label}`}
        disabled={!editor.isEditable}
        className="flex h-7 min-w-28 max-w-52 shrink-0 items-center whitespace-nowrap justify-between gap-1 rounded-xs px-2 text-meta text-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring disabled:opacity-50"
      >
        <span className="truncate">{label}</span>
        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-(--available-height) w-auto min-w-64 overflow-y-auto" finalFocus={() => {
          const back = !picked.current;
          picked.current = false;
          return back;
        }}>
        {inList && <p className="px-2 pt-1 pb-1.5 text-meta text-muted-foreground">{NOT_IN_LIST}</p>}
        {STYLE_GROUPS.map((group, i) => (
          <DropdownMenuGroup key={group} className={cn(i > 0 && "mt-1 border-t border-divider pt-1")}>
            <DropdownMenuLabel>{group}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={current} onValueChange={(v) => pick(String(v))}>
              {PARAGRAPH_STYLES.filter((p) => p.group === group).map((p) => (
                <DropdownMenuRadioItem key={p.id} value={p.id} closeOnClick disabled={inList && p.id !== "body"} title={inList && p.id !== "body" ? undefined : `${p.wordName} in Word`} className="py-1.5 pointer-coarse:min-h-11">
                  <StyleSample id={p.id} label={p.label} word={p.word} />
                  {"key" in p && <DropdownMenuShortcut className="mr-5">{`${alt}${p.key}`}</DropdownMenuShortcut>}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        ))}
        <DropdownMenuGroup className="mt-1 border-t border-divider pt-1">
          <DropdownMenuLabel>{selected ? WORD_STYLE_GROUP : `${WORD_STYLE_GROUP}: ${SELECT_FIRST}`}</DropdownMenuLabel>
          {CHARACTER_STYLES.map((c) => (
            <DropdownMenuCheckboxItem key={c.id} checked={run === c.id} disabled={!selected && run !== c.id} onCheckedChange={() => pickRun(c.id)} closeOnClick title={selected || run === c.id ? `${wordName(c)} in Word` : undefined} className="py-1.5 pointer-coarse:min-h-11">
              <RunSample id={c.id} label={c.label} />
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
        <p className="border-t border-divider px-2 pt-1.5 pb-1 text-meta text-muted-foreground">Headings stay out of the table of contents.</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A style's name, drawn in the style's own look, on one line. */
function StyleSample({ id, label, word }: { id: ParagraphStyleId; label: string; word: string }) {
  const marked = markedId(id);
  const look = marked ? styledLook(marked) : id === "h1" ? "text-body font-semibold" : id === "h2" || id === "h3" ? "font-semibold" : "";
  const hue = marked && BLUES.has(marked) ? paperLook(word, NO_FORMAT)?.color : undefined;
  const raw = hue ? (templateColour(word) ?? hue) : undefined;
  return (
    <span
      style={hue ? ({ "--hue": hue, "--hue-dark": raw } as CSSProperties) : undefined}
      className={cn("truncate whitespace-nowrap", hue ? cn(look.replace("text-blue-text", ""), HUE) : look, marked === "kpi-number" && "text-title")}
    >
      {label}
    </span>
  );
}

/** D-653: a word style's name, in its colour. */
function RunSample({ id, label }: { id: CharacterStyleId; label: string }) {
  return (
    <span style={runVars(id)} className={cn("truncate whitespace-nowrap", RUN_CLASS)}>
      {label}
    </span>
  );
}

const SELECT_FIRST = "select the words first";

/** Design: each blue draws in its paper hue, so two blues differ here as they do on the page; the dark theme uses the template's own colour, a little lighter. */
const BLUES = new Set<string>(["eyebrow-blue", "debtnext-eyebrow-blue", "debtnext-eyebrow-light-blue"]);
const HUE = "text-(color:--hue) dark:text-[color-mix(in_oklab,var(--hue-dark)_80%,white)]";
const NO_FORMAT: PaperFormat = { font: null, size_pt: null };


const NOT_IN_LIST = "Not in a list: end the list first";

/** At a phone's width the Style menu is the app's bottom sheet, with 44 px rows (D-287). */
function StyleSheet({ editor, current, label, inList, pick, run, selected, pickRun }: { editor: Editor; current: ParagraphStyleId; label: string; inList: boolean; pick: (id: string) => void; run: CharacterStyleId | null; selected: boolean; pickRun: (id: CharacterStyleId) => void }) {
  const [open, setOpen] = useState(false);
  const drag = useDragSheet({ onDown: () => setOpen(false) });
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        aria-label={`Style: ${label}`}
        disabled={!editor.isEditable}
        onMouseDown={(e) => e.preventDefault()}
        className="flex h-11 w-22 shrink-0 items-center justify-between gap-1 rounded-xs px-2 text-meta whitespace-nowrap text-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring disabled:opacity-50"
      >
        <span className="truncate">{label}</span>
        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </SheetTrigger>
      <SheetContent side="bottom" showCloseButton={false} finalFocus={false} style={drag.style} className="max-h-[80dvh] gap-0">
        <div {...drag.handle} className="shrink-0 touch-none">
          <span aria-hidden className="mx-auto mt-2 block h-1 w-9 rounded-full bg-border-strong" />
          <div className="flex items-center gap-2 py-1 pr-1 pl-4">
            <SheetTitle className="min-w-0 flex-1 truncate">Style</SheetTitle>
            <SheetClose aria-label="Close" className="inline-grid size-11 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring">
              <X aria-hidden className="size-4" />
            </SheetClose>
          </div>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain border-t border-border px-2 pb-4">
          {inList && <p className="px-2 pt-2 text-meta text-muted-foreground">{NOT_IN_LIST}</p>}
          {STYLE_GROUPS.map((group) => (
            <RadioGroup key={group} aria-label={group} value={current} onValueChange={(v) => { pick(String(v)); setOpen(false); }} className="gap-0 pt-2 [&+&]:mt-2 [&+&]:border-t [&+&]:border-divider">
              <p aria-hidden className="px-2 pb-1 text-meta text-muted-foreground">{group}</p>
              {PARAGRAPH_STYLES.filter((p) => p.group === group).map((p) => (
                <Radio.Root
                  key={p.id}
                  value={p.id}
                  disabled={inList && p.id !== "body"}
                  onClick={() => setOpen(false)}
                  className="flex min-h-11 w-full items-center gap-3 rounded-sm px-2 text-left outline-none hover:bg-surface-hover focus-visible:focus-ring data-disabled:opacity-50"
                >
                  <span className="grid size-4 shrink-0 place-items-center">
                    <Radio.Indicator>
                      <Check aria-hidden className="size-4" />
                    </Radio.Indicator>
                  </span>
                  <StyleSample id={p.id} label={p.label} word={p.word} />
                </Radio.Root>
              ))}
            </RadioGroup>
          ))}
          <div role="group" aria-label={selected ? WORD_STYLE_GROUP : `${WORD_STYLE_GROUP}: ${SELECT_FIRST}`} className="mt-2 border-t border-divider pt-2">
            <p aria-hidden className="px-2 pb-1 text-meta text-muted-foreground">{selected ? WORD_STYLE_GROUP : `${WORD_STYLE_GROUP}: ${SELECT_FIRST}`}</p>
            {CHARACTER_STYLES.map((c) => (
              <button
                key={c.id}
                type="button"
                role="checkbox"
                aria-checked={run === c.id}
                disabled={!selected && run !== c.id}
                onClick={() => {
                  pickRun(c.id);
                  setOpen(false);
                }}
                className="flex min-h-11 w-full items-center gap-3 rounded-sm px-2 text-left outline-none hover:bg-surface-hover focus-visible:focus-ring disabled:opacity-50"
              >
                <span className="grid size-4 shrink-0 place-items-center">{run === c.id && <Check aria-hidden className="size-4" />}</span>
                <RunSample id={c.id} label={c.label} />
              </button>
            ))}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
