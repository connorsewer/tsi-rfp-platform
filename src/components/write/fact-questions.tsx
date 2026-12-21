"use client";

import { useRouter } from "next/navigation";
import { parseAsString, useQueryState } from "nuqs";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { decideFactRequestAct, undoFactAnswerAct } from "@/app/rfps/[rfp_id]/drafting/registry/actions";
import { FacetMenu } from "@/components/tsi/facet-menu";
import { FormField } from "@/components/tsi/form-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow, TableRowHead } from "@/components/ui/table";
import type { FactRequestRow } from "@/lib/facts/fact-home";
import type { ClosedQuestion } from "@/lib/facts/questions";
import { monthDay } from "@/lib/format/date";
import { EVERY_DEPARTMENT, questionDepartments, shownDepartment } from "@/lib/facts/question-departments";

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
  // The certification check's flag on the value last pressed, until the person vouches for it or changes it.
  const [flagged, setFlagged] = useState<{ value: string; flag: string } | null>(null);
  const depts = questionDepartments(questions);
  // In the URL, so the page head's count line reads the same department (`shownDepartment`).
  const [param, setParam] = useQueryState("dept", parseAsString.withOptions({ history: "replace" }));
  const dept = shownDepartment(questions, mine, param);
  const [more, setMore] = useState(false);
  const words = find.trim().toLowerCase();
  const shown = questions.filter((q) => (!dept || q.question?.department_id === dept) && (!words || `${q.label} ${q.asked}`.toLowerCase().includes(words)));
  // One department chosen: its name in every row says nothing, so the column goes.
  const deptColumn = !dept;
  const cols = deptColumn ? 4 : 3;
  const page = more ? shown : shown.slice(0, PAGE);

  const run = (q: FactRequestRow, decision: "apply" | "dismiss", value?: string, vouched?: boolean) =>
    start(async () => {
      const r = await decideFactRequestAct(q.request_id, decision, value ?? null, vouched);
      if (!r.ok && "flagged" in r && r.flagged && value) return void setFlagged({ value, flag: r.flagged });
      if (!r.ok) return void toast.error(r.message);
      setAnswering(null);
      setFlagged(null);
      const batch = "batch" in r ? r.batch : undefined;
      toast(r.message, batch ? { action: { label: "Undo", onClick: () => void undoFactAnswerAct(batch).then((u) => (u.ok ? toast(u.message) : toast.error(u.message), router.refresh())) } } : undefined);
      router.refresh();
    });

  return (
    <>
      {depts.length > 1 && (
        <div className="flex shrink-0 items-center gap-2 px-4 pb-3 @xl:px-7">
          <FacetMenu name="Department" value={dept} options={depts.map(([id]) => id)} anyLabel="Every department" onChange={(v) => void setParam(v ?? EVERY_DEPARTMENT)} labelFor={(id) => `${depts.find(([d]) => d === id)?.[1] ?? id} · ${questions.filter((q) => q.question?.department_id === id).length}`} />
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
      <AnswerDialog
        question={answering}
        pending={pending}
        flagged={flagged}
        onClose={() => {
          setAnswering(null);
          setFlagged(null);
        }}
        onSave={(q, value) => run(q, "apply", value, flagged?.value === value)}
      />
    </>
  );
}

function AnswerDialog({ question, pending, flagged, onClose, onSave }: { question: FactRequestRow | null; pending: boolean; /** The check's flag on the value last pressed. */ flagged: { value: string; flag: string } | null; onClose: () => void; onSave: (q: FactRequestRow, value: string) => void }) {
  const [shown, setShown] = useState<string | null>(null);
  const [value, setValue] = useState("");
  // Fresh value for each question opened: the one the bids used most recently, unless the certification check flags
  // it, when the box starts empty so one press never records a claim TSI may not make.
  // Closing forgets the edit, so the same question opened again (or again after Undo) starts fresh too.
  const suggestedFlag = question?.question?.flag ?? null;
  if ((question?.request_id ?? null) !== shown) {
    setShown(question?.request_id ?? null);
    if (question) setValue(suggestedFlag ? "" : question.asked);
  }
  const warned = flagged && flagged.value === value.trim() ? flagged.flag : null;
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
          {suggestedFlag && (
            <p className="text-meta text-pretty">
              <span className="text-muted-foreground">The bids said “{question?.asked}”. </span>
              {/* Once a press flags the value in the box, the flag shows once, under the box. */}
              {!warned && <span className="text-attention">{suggestedFlag}</span>}
            </p>
          )}
          <FormField
            label="Value"
            hint={
              <>
                {question?.question?.differ && question.question.why && <span className="block">{question.question.why}</span>}
                {seen.length > 0 && (
                  <span className="mt-1 block">
                    Other bids said
                    <span className="mt-1 grid gap-1">
                      {seen.map((v) => (
                        <span key={v} className="flex items-baseline justify-between gap-3">
                          <span className="min-w-0 text-pretty text-foreground">{v}</span>
                          <Button type="button" size="sm" variant="ghost" className="shrink-0" onClick={() => setValue(v)} aria-label={`Use this: ${v}`}>
                            Use this
                          </Button>
                        </span>
                      ))}
                    </span>
                  </span>
                )}
              </>
            }
          >
            <Textarea value={value} onChange={(e) => setValue(e.target.value)} rows={3} placeholder={suggestedFlag ? "Type the value you can vouch for" : undefined} aria-describedby={warned ? "answer-flag" : undefined} />
          </FormField>
          {warned && (
            <p id="answer-flag" role="status" className="text-meta text-attention text-pretty">
              {warned} Change the value, or add it anyway if you vouch for it.
            </p>
          )}
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="answer-question" disabled={pending || !value.trim()} pending={pending}>
            {warned ? "Add anyway" : "Add as a fact"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * D-513. The questions closed as "Not a fact we keep", each with Undo, so a closing has a way back after its toast is
 * gone. Undo opens the question again where the department sees it.
 */
export function ClosedQuestions({ closed, canAnswer, find = "" }: { closed: ClosedQuestion[]; canAnswer: boolean; find?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const words = find.trim().toLowerCase();
  const shown = closed.filter((c) => !words || c.label.toLowerCase().includes(words));
  const undo = (c: ClosedQuestion) =>
    start(async () => {
      const u = await undoFactAnswerAct(c.batch!);
      if (u.ok) toast(u.message);
      else toast.error(u.message);
      router.refresh();
    });
  return (
    <Table scroll="pane" fixed stack inset="page" frameClassName="border-t border-border" aria-label="Questions closed as not a fact we keep">
      <TableHeader sticky>
        <TableRow>
          <TableHead className="w-auto">Fact</TableHead>
          <TableHead hide="2xl" className="w-[11rem]">
            Department
          </TableHead>
          <TableHead className="w-[14rem]">Closed by</TableHead>
          <TableHead className="w-[7rem]">
            <span className="sr-only">Acts</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {shown.length === 0 && <TableEmpty colSpan={4}>No closed question matches those words.</TableEmpty>}
        {shown.map((c) => (
          <TableRow key={c.request_id}>
            <TableRowHead top stack="lead" className="font-semibold">
              {c.label}
            </TableRowHead>
            <TableCell top hide="2xl" className="text-muted-foreground">
              {c.department ?? "No department"}
            </TableCell>
            <TableCell top stack="meta" className="text-muted-foreground">
              {c.closed_by}
              {c.decided_at ? `, ${monthDay(c.decided_at)}` : ""}
            </TableCell>
            <TableCell top stack="meta">
              {canAnswer && c.batch && (
                <span className="flex justify-end max-sm:mt-1 max-sm:justify-start">
                  <Button size="sm" variant="ghost" disabled={pending} onClick={() => undo(c)}>
                    Undo
                  </Button>
                </span>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
