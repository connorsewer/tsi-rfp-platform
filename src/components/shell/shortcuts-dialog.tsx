"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { KbdHint } from "@/components/tsi/kbd-hint";

const GROUPS: Array<{ title: string; keys: Array<[string, string]> }> = [
  {
    title: "Everywhere",
    keys: [
      ["⌘K", "Search RFPs, answers and acts"],
      ["[", "Collapse or expand the rail"],
      ["⌘\\", "Toggle the evidence panel"],
      ["G then T, R, L, I", "Go to Today, RFPs, Library, Intake"],
      ["⌘⇧D", "Compact or comfortable rows"],
      ["?", "This list"],
      ["Esc", "Close the topmost overlay"],
    ],
  },
  { title: "Inside an RFP", keys: [["1 to 6", "Triage, Plan & assign, Draft, Review, Submit, Debrief"]] },
  {
    title: "Today",
    keys: [
      ["J / K", "Next or previous act"],
      ["↵", "Focus the act's form"],
      ["⌘↵", "Record the open act"],
      ["O", "Open the act in its stage"],
    ],
  },
  {
    title: "Draft › Answers",
    keys: [
      ["J / K", "Next or previous answer"],
      ["/", "Filter the list"],
      ["E", "Edit the answer"],
      ["⌘↵", "Approve, or save while editing"],
      ["D", "Draft this answer"],
      ["C", "Run checks"],
      ["1 to 9", "Open citation N"],
    ],
  },
];

/** `?` anywhere. The Today order rule is printed on the Today page itself. */
export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Single keys work when the cursor isn&rsquo;t in a field.</DialogDescription>
        </DialogHeader>
        <div className="grid max-h-[60dvh] gap-4 overflow-y-auto">
          {GROUPS.map((g) => (
            <section key={g.title}>
              <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground">{g.title}</h3>
              <dl className="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1.5 text-table">
                {g.keys.map(([k, v]) => (
                  <div key={k} className="contents">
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
