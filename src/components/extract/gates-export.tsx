"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { FormError } from "@/components/tsi/form-error";
import { RecordsAs } from "@/components/tsi/human-act";
import { useToolbarAct } from "@/components/tsi/list-toolbar";
import { Segmented } from "@/components/tsi/sub-nav";
import { EXPERT_GROUPS, gatesOf, groupCounts, GROUP_WORDS, pickGates, type ExpertGroup, type ExportChoice, type GroupWords } from "@/lib/extract/expert-groups";
import type { RequirementView } from "@/lib/extract/requirements-view";
import { cn } from "@/lib/utils";

type Format = "xlsx" | "docx" | "text";
const FORMAT_WORDS: Record<Format, string> = { xlsx: "Excel", docx: "Word", text: "Text to copy" };
const PRESS: Record<Format, string> = { xlsx: "Download Excel", docx: "Download Word", text: "Copy text" };

export interface GatesExportActs {
  text: (rfp_id: string, choice: ExportChoice) => Promise<{ ok: true; text: string; count: number } | { ok: false; message: string }>;
  recordCopy: (rfp_id: string, choice: ExportChoice) => Promise<{ ok: boolean }>;
  /** D-408. Each group's department name as People shows it now. */
  words?: GroupWords;
}

const gatesWord = (n: number, open: boolean, group: ExpertGroup | null, words: GroupWords) => `${n} ${open ? "open " : ""}${group ? `${words[group]} ` : ""}${n === 1 ? "gate" : "gates"}`;

/**
 * D-395. The gates out of Signet, for one expert group or all, as Excel, Word or text to copy (Nikki, 11-05: Sarah
 * sends each group's gates by email). The Gates view's File filter carries in. Each export is recorded; an export is
 * not a send, so nothing here marks a gate as asked.
 */
export function ExportGates({ rfpId, rows, file, actorName, acts, departmentKey }: { rfpId: string; rows: readonly RequirementView[]; file: string | null; actorName: string; acts: GatesExportActs; /** D-578: a department's key, so a department chosen as a row's Expert decides its gate's group. */ departmentKey?: (department_id: string) => string | null | undefined }) {
  const words = acts.words ?? GROUP_WORDS;
  const gates = useMemo(() => gatesOf(rows, departmentKey, words), [rows, departmentKey, words]);
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState<ExpertGroup | "all">("all");
  const [onlyOpen, setOnlyOpen] = useState(true);
  const [format, setFormat] = useState<Format>("xlsx");
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState<{ key: string; text: string } | null>(null);
  const [pending, start] = useTransition();

  const inView = gates.filter((g) => !file || g.file === file);
  const anyOpen = inView.some((g) => g.open);
  // Open or every gate is a choice only when the two differ: some gate here is open and some is decided.
  const both = anyOpen && inView.some((g) => !g.open);
  const openOnly = onlyOpen && anyOpen;
  const counts = groupCounts(gates, { open: openOnly, file });
  const choice: ExportChoice = { group: group === "all" ? null : group, open: openOnly, file };
  const picked = pickGates(gates, choice);
  const twins = picked.filter((g) => g.same.length > 0).length;
  const key = JSON.stringify(choice);

  // Text is read when chosen, so the press itself copies: a browser lets a page copy only during the press.
  useEffect(() => {
    if (!open || format !== "text" || picked.length === 0 || text?.key === key) return;
    let live = true;
    void acts.text(rfpId, choice).then((r) => {
      if (!live) return;
      if (r.ok) setText({ key, text: r.text });
      else setError(r.message);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for the choice.
  }, [open, format, key, picked.length]);

  const item = () => <DropdownMenuItem onClick={() => setOpen(true)}>Download gates</DropdownMenuItem>;
  const inMore = useToolbarAct(item, { shown: gates.length > 0 });
  if (gates.length === 0) return null;

  const download = () =>
    start(async () => {
      setError(null);
      const params = new URLSearchParams({ format });
      if (choice.group) params.set("group", choice.group);
      if (!choice.open) params.set("gates", "every");
      if (choice.file) params.set("file", choice.file);
      const res = await fetch(`/rfps/${encodeURIComponent(rfpId)}/requirements/gates-export?${params}`);
      if (!res.ok) return setError((await res.text()) || "Signet could not make the file. Try again.");
      const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("Content-Disposition") ?? "")?.[1];
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = name ? decodeURIComponent(name) : `gates.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      setOpen(false);
      toast(`Downloaded ${gatesWord(picked.length, choice.open, choice.group, words)} as ${FORMAT_WORDS[format]}.`);
    });

  const copy = () => {
    if (!text || text.key !== key) return setError("The text is still loading. Press again in a moment.");
    setError(null);
    navigator.clipboard.writeText(text.text).then(
      () => {
        void acts.recordCopy(rfpId, choice);
        setOpen(false);
        toast(`Copied ${gatesWord(picked.length, choice.open, choice.group, words)}.`);
      },
      () => setError("The browser did not let Signet copy the text."),
    );
  };

  const groups = (["all", ...EXPERT_GROUPS] as const).filter((g) => g === "all" || counts[g] > 0 || g === group);
  return (
    <>
      <Button type="button" size="sm" variant="outline" className={cn("shrink-0", inMore)} onClick={() => setOpen(true)}>
        Download gates
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setError(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <form
            className="grid min-w-0 gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (pending) return;
              if (picked.length === 0) return setError("No gates match this choice. Choose another department.");
              if (format === "text") copy();
              else download();
            }}
          >
            <DialogHeader>
              <DialogTitle>Download gates</DialogTitle>
              <DialogDescription className="text-pretty">Choose the gates to send to experts by email.</DialogDescription>
            </DialogHeader>
            <fieldset className="grid min-w-0 gap-1.5">
              <legend className="mb-1.5 text-meta text-muted-foreground">Department</legend>
              <Segmented label="Department" value={group} onValueChange={setGroup} options={groups.map((g) => ({ value: g, label: g === "all" ? "All" : words[g], count: counts[g] }))} />
            </fieldset>
            {both && (
              <fieldset className="grid min-w-0 gap-1.5">
                <legend className="mb-1.5 text-meta text-muted-foreground">Gates</legend>
                <Segmented
                  label="Gates"
                  value={onlyOpen ? "open" : "every"}
                  onValueChange={(v) => setOnlyOpen(v === "open")}
                  options={[
                    { value: "open", label: "Open" },
                    { value: "every", label: "Every gate" },
                  ]}
                />
              </fieldset>
            )}
            <fieldset className="grid min-w-0 gap-1.5">
              <legend className="mb-1.5 text-meta text-muted-foreground">Format</legend>
              <Segmented label="Format" value={format} onValueChange={setFormat} options={(["xlsx", "docx", "text"] as const).map((f) => ({ value: f, label: FORMAT_WORDS[f] }))} />
            </fieldset>
            <p className="text-table text-pretty">
              {picked.length === 0 ? `No ${choice.open ? "open " : ""}gates${choice.group ? ` in ${words[choice.group]}` : ""}. Choose ${choice.open && both ? "Every gate or " : ""}another department.` : `${gatesWord(picked.length, choice.open, choice.group, words)}${file ? " from the file the list shows" : ""}.`}
              {twins > 0 && ` ${twins === 1 ? "1 has" : `${twins} have`} exactly the same words as another gate. The file names the pairs.`}
            </p>
            {error && <FormError>{error}</FormError>}
            <DialogFooter className="sm:flex-wrap sm:items-center">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              {/* Directly under the one primary: a phone's column is reversed, so the press sits on top and this under it. */}
              <RecordsAs actorName={actorName} className="basis-full text-meta sm:order-last sm:text-right" />
              <button type="submit" aria-busy={pending || undefined} className={buttonVariants({ size: "sm" })}>
                {PRESS[format]}
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
