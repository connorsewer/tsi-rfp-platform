"use client";

import { useEffect, useId, useRef } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { KbdHint, PlatformKeys } from "@/components/tsi/kbd-hint";
import { displayKeys, isSingleKey } from "@/lib/keys/chord";
import { useKeymapEntries, useSingleKeys, type Entry } from "./keymap";

const RANK = { ask: 3, region: 2, page: 1, global: 0 } as const;

/**
 * What `?` lists: the labelled keys live on this page, from the keymap itself (D-100), so the
 * sheet can't drift from the code. A key another layer takes over here is left out, as is a
 * region's or Ask's key while its region or the Ask panel isn't on the page. Ask's keys work only
 * with focus in the panel, so they never hide the page's own. With single keys turned off, only
 * the keys that still work are listed.
 */
export function liveGroups(entries: Entry[], singleKeys = true): Array<{ title: string; keys: Array<[string, string]> }> {
  const on = entries.filter((e) => e.enabled && ((e.layer !== "region" && e.layer !== "ask") || e.within?.current));
  const shadowed = (e: Entry) =>
    on.some((o) => o !== e && o.layer !== "ask" && RANK[o.layer] > RANK[e.layer] && o.keys.split("|").some((k) => e.keys.split("|").some((m) => m.trim() === k.trim())));
  const groups = new Map<string, Array<[string, string]>>();
  for (const e of on) {
    if (!e.label || shadowed(e)) continue;
    const alternatives = e.keys.split("|").filter((k) => singleKeys || !isSingleKey(k));
    if (!alternatives.length) continue;
    const keys = alternatives.map((k) => displayKeys(k)).join(" / ");
    // A digit labelled "(1 to 6)" stands for its run of unlabelled neighbours.
    const range = /\((\d) to (\d)\)$/.exec(e.label);
    const shown = range ? `${range[1]} to ${range[2]}` : keys;
    groups.set(e.group, [...(groups.get(e.group) ?? []), [shown, e.label.replace(/ \(\d to \d\)$/, "")]]);
  }
  // The page's own keys first, the shell's last.
  return [...groups.entries()].map(([title, keys]) => ({ title, keys })).sort((a, b) => Number(a.title === "Everywhere") - Number(b.title === "Everywhere"));
}

/** `?` anywhere. The Today order rule is printed on the Today page itself. */
export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [singleKeys, setSingleKeys] = useSingleKeys();
  const groups = liveGroups(useKeymapEntries(), singleKeys);
  const ids = { box: useId(), hint: useId() };
  // `?` opens it from wherever the cursor was, with no trigger to go back to,
  // so it remembers the last thing focused outside it and gives focus back there on close.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) return;
    const remember = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement) opener.current = e.target;
    };
    document.addEventListener("focusin", remember);
    return () => document.removeEventListener("focusin", remember);
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" finalFocus={() => (opener.current?.isConnected ? opener.current : true)}>
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>The keys that work on this page. Single keys work when the cursor is not in a field.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.box} className="flex items-center gap-2 text-table">
            <Checkbox id={ids.box} checked={singleKeys} onCheckedChange={(v) => setSingleKeys(v === true)} aria-describedby={ids.hint} />
            Single-key shortcuts
          </label>
          <p id={ids.hint} className="pl-6 text-meta text-pretty text-muted-foreground">
            Turn these off if a key does something you did not mean, for example with speech input.{" "}
            <PlatformKeys>{"Shortcuts such as ⌘K still work, and ⌘/ opens this list."}</PlatformKeys> This browser keeps your choice.
          </p>
        </div>
        <div className="grid max-h-[60dvh] gap-4 overflow-y-auto">
          {groups.map((g) => (
            <section key={g.title}>
              <h3 className="mb-1.5 text-meta font-semibold text-muted-foreground">{g.title}</h3>
              <dl className="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1.5 text-table">
                {g.keys.map(([k, v]) => (
                  <div key={`${k}${v}`} className="contents">
                    <dt>
                      <KbdHint announce>{k}</KbdHint>
                    </dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
