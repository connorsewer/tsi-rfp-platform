"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { decideFactRequestAct, undoFactAnswerAct } from "@/app/rfps/[rfp_id]/drafting/registry/actions";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { FormField } from "@/components/tsi/form-field";
import { LINK_INLINE } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow, TableRowHead } from "@/components/ui/table";
import type { FactRequestRow } from "@/lib/facts/fact-home";
import { cn } from "@/lib/utils";

/** How many questions show before "Show more". */
const PAGE = 40;

/** What a value seen in bids says, without the "(1 bids, last ...)" the list keeps. */
const seenValue = (s: string) => s.replace(/\s*\(\d+ bids?, last [^)]*\)\s*$/, "");

/**
 * D-513. Facts read in TSI's sent bids, each asked once of the department that keeps it. A person adds one as a fact
 * with the value they vouch for (it starts from the value the bids used most recently), or closes it. Nothing reaches a
 * draft until then. The department routes the question; anyone who edits may answer it (D-536). Each answer has Undo.
 */
export function FactQuestions({ questions, canAnswer, mine, find = "" }: { questions: FactRequestRow[]; canAnswer: boolean; /** The departments the signed-in person is in: the list opens on theirs. */ mine: string[]; /** The toolbar's Find words. */ find?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [answering, setAnswering] = useState<FactRequestRow | null>(null);
  const depts = [...new Map(questions.filter((q) => q.question?.department_id).map((q) => [q.question!.department_id!, q.question!.department ?? "No department"])).entries()];
  const opening = mine.find((d) => depts.some(([id]) => id === d)) ?? null;
  const [chosen, setDept] = useState<string | null>(opening);
  // A department whose last question was just answered drops out of the menu, so the list falls back to every department.
  const dept = chosen && depts.some(([id]) => id === chosen) ? chosen : null;
  const [more, setMore] = useState(false);
  const words = find.trim().toLowerCase();
  const shown = questions.filter((q) => (!dept || q.question?.department_id === dept) && (!words || `${q.label} ${q.asked}`.toLowerCase().includes(words)));
  // One department chosen: its name in every row says nothing, so the column goes.
  const deptColumn = !dept;
  const cols = deptColumn ? 4 : 3;
  const page = more ? shown : shown.slice(0, PAGE);

  const run = (q: FactRequestRow, decision: "apply" | "dismiss", value?: string) =>
    start(async () => {
      const r = await decideFactRequestAct(q.request_id, decision, value ?? null);
      if (!r.ok) return void toast.error(r.message);
      setAnswering(null);
      const batch = "batch" in r ? r.batch : undefined;
      toast(r.message, batch ? { action: { label: "Undo", onClick: () => void undoFactAnswerAct(batch).then((u) => (u.ok ? toast(u.message) : toast.error(u.message), router.refresh())) } } : undefined);
      router.refresh();
    });

  return (
    <>
      {depts.length > 1 && (
        <div className="flex shrink-0 items-center gap-2 px-4 pb-3 @xl:px-7">
          <FacetMenu name="Department" value={dept} options={depts.map(([id]) => id)} anyLabel="Every department" onChange={(v) => setDept(v)} labelFor={(id) => `${depts.find(([d]) => d === id)?.[1] ?? id} · ${questions.filter((q) => q.question?.department_id === id).length}`} />
        </div>
      )}
      <Table scroll="pane" fixed stack inset="page" frameClassName="border-t border-border" aria-label="Questions from sent bids">
        <TableHeader sticky>
          <TableRow>
            <TableHead className="w-[15rem] @max-2xl:w-2/5">Fact</TableHead>
            <TableHead className="w-auto">What the bids said</TableHead>
            {deptColumn && (
              <TableHead hide="2xl" className="w-[11rem]">
                Department
              </TableHead>
            )}
            <TableHead className="w-[18rem]">
              <span className="sr-only">Acts</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.length === 0 && <TableEmpty colSpan={cols}>{words ? "No question matches those words." : "No questions for this department."}</TableEmpty>}
          {page.map((q) => (
            <TableRow key={q.request_id}>
              <TableRowHead top stack="lead" className="font-semibold">
                {q.label}
              </TableRowHead>
              <TableCell top stack="body" className="max-w-0">
                <span className="block text-pretty">{q.asked || <span className="text-muted-foreground">No value yet</span>}</span>
                <span className="block text-meta text-muted-foreground">
                  Seen in {q.question!.bids} {q.question!.bids === 1 ? "bid" : "bids"}
                  {q.question!.differ ? " · The bids differ" : ""}
                </span>
                {q.question!.flag && <span className="block text-meta text-attention text-pretty">{q.question!.flag}</span>}
              </TableCell>
              {deptColumn && (
                <TableCell top hide="2xl" className="text-muted-foreground">
                  {q.question!.department ?? "No department"}
                </TableCell>
              )}
              <TableCell top stack="meta">
                {canAnswer && (
                  <span className="flex justify-end gap-1 max-sm:mt-1 max-sm:justify-start">
                    <Button size="sm" variant="outline" disabled={pending} onClick={() => setAnswering(q)}>
                      Add as a fact
                    </Button>
                    <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(q, "dismiss")}>
                      Not a fact we keep
                    </Button>
                  </span>
                )}
              </TableCell>
            </TableRow>
          ))}
          {!more && shown.length > PAGE && (
            <TableRow>
              <TableCell colSpan={cols} stack="body">
                <Button size="sm" variant="ghost" onClick={() => setMore(true)}>
                  Show {shown.length - PAGE} more
                </Button>
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      <AnswerDialog question={answering} pending={pending} onClose={() => setAnswering(null)} onSave={(q, value) => run(q, "apply", value)} />
    </>
  );
}

function AnswerDialog({ question, pending, onClose, onSave }: { question: FactRequestRow | null; pending: boolean; onClose: () => void; onSave: (q: FactRequestRow, value: string) => void }) {
  const [shown, setShown] = useState<string | null>(null);
  const [value, setValue] = useState("");
  // Fresh value for each question opened: the one the bids used most recently.
  // Closing forgets the edit, so the same question opened again (or again after Undo) starts fresh too.
  if ((question?.request_id ?? null) !== shown) {
    setShown(question?.request_id ?? null);
    if (question) setValue(question.asked);
  }
  const seen = [...new Set((question?.question?.seen ?? []).map(seenValue))].filter((v) => v && v !== value).slice(0, 4);
  return (
    <Dialog open={!!question} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add {question?.label} as a fact</DialogTitle>
          <DialogDescription>Give the value you vouch for: you keep the fact, and every draft reads it from now on.</DialogDescription>
        </DialogHeader>
        <form
          id="answer-question"
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (question && value.trim()) onSave(question, value.trim());
          }}
        >
          <FormField
            label="Value"
            hint={
              <>
                {question?.question?.differ && question.question.why && <span className="block">{question.question.why}</span>}
                {seen.length > 0 && (
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    Other bids said
                    {seen.map((v) => (
                      <button key={v} type="button" onClick={() => setValue(v)} className={cn(LINK_INLINE, "text-left")}>
                        {v}
                      </button>
                    ))}
                  </span>
                )}
              </>
            }
          >
            <Textarea value={value} onChange={(e) => setValue(e.target.value)} rows={3} />
          </FormField>
          {question?.question?.flag && <p className="text-meta text-attention text-pretty">{question.question.flag}</p>}
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="answer-question" disabled={pending || !value.trim()} pending={pending}>
            Add as a fact
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
