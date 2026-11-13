"use client";

import { count } from "@/lib/format/count";
import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/tsi/tip";
import { useCanWrite, WhoCan } from "@/components/shell/who-can";

type Run = (rfp_id: string) => Promise<{ ok: boolean; message: string }>;

/**
 * The list's whole-RFP acts in one place: the next acts as buttons (Stop while a run
 * goes, else Draft all and Approve the clean answers), the rest in More, and one line that says
 * Replaces three stacked rows. Where the list stands is the list's count line, not here.
 */
export function ListActs({
  rfpId,
  actorId,
  remaining,
  cost,
  reads,
  running,
  draftAll,
  stop,
  lastTime,
  startFromLastTime,
  clean,
  approveClean,
  review = false,
  scope = null,
  takeBack = null,
  putBack = null,
}: {
  rfpId: string;
  actorId: string;
  remaining: number;
  /** What Draft all spends, "about $8.20", asked before it starts. */
  cost?: string | null;
  /** D-194 3d: what the drafts will read about the bid (DrafterReads), asked beside the cost. */
  reads?: React.ReactNode;
  running: boolean;
  draftAll: Run;
  stop: Run;
  /** `from` names the bid: "the 2023 submission", or "the cancelled 2026 bid" (D-224). */
  lastTime: { from: string; ready: number } | null;
  startFromLastTime: (rfp_id: string, actor_id: string) => Promise<{ ok: boolean; message: string }>;
  /** Answers nothing asks a person about. */
  clean: number;
  approveClean: Run;
  /** Change 7: Review › To approve. Its one act is approving the clean answers; drafting stays on Draft. */
  review?: boolean;
  /** D-202: "Drafts from DebtNext and shared entries." on a DebtNext or VetVantage bid. */
  scope?: string | null;
  /** D-506 step 2: the newest first-drafts run, while something of it can still be taken back. */
  takeBack?: { changes: number; run: Run; undo: Run } | null;
  /** D-506b: what a take back withdrew, while something of it can still be put back. */
  putBack?: { changes: number; run: Run } | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [confirmClean, setConfirmClean] = useState(false);
  const [confirmTakeBack, setConfirmTakeBack] = useState(false);
  const call = (fn: () => Promise<{ ok: boolean; message: string }>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      if (r.ok) toast(r.message);
      else toast.error(r.message);
      after?.();
      router.refresh();
    });
  const canWrite = useCanWrite();
  const cleanDialog = (
    <AlertDialog open={confirmClean} onOpenChange={setConfirmClean}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Approve {count(clean, "clean answer")}?</AlertDialogTitle>
          <AlertDialogDescription>
            Signet lists an answer here only when: the checks ran on this version; every statement has a source; it meets every confidence level in the policy; it has no open question; its library sources did not change; and it fits the length limit. Each answer is approved separately, under your name. An answer with a warning is never in this list.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button pending={pending} onClick={() => call(() => approveClean(rfpId), () => setConfirmClean(false))}>
            Approve {clean}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  const keepFirstDrafts = useRef<HTMLButtonElement>(null);
  const takeBackDialog = takeBack && (
    <AlertDialog open={confirmTakeBack} onOpenChange={setConfirmTakeBack}>
      {/* The way out has the focus: Enter alone never takes the drafts back. */}
      <AlertDialogContent initialFocus={keepFirstDrafts}>
        <AlertDialogHeader>
          <AlertDialogTitle>Take back the first drafts?</AlertDialogTitle>
          <AlertDialogDescription>
            Signet withdraws the {count(takeBack.changes, "change")} from its first drafts that nobody touched, and first drafts do not start again until you put them back from More.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={keepFirstDrafts}>Cancel</AlertDialogCancel>
          <Button
            pending={pending}
            onClick={() =>
              start(async () => {
                const r = await takeBack.run(rfpId);
                // The way back sits on the toast too, so a person need not remember More.
                if (r.ok) toast(r.message, { duration: 10_000, action: { label: "Put back", onClick: () => call(() => takeBack.undo(rfpId)) } });
                else toast.error(r.message);
                setConfirmTakeBack(false);
                router.refresh();
              })
            }
          >
            Take back {takeBack.changes}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  if (review) {
    if (!canWrite || clean === 0) return null;
    return (
      <>
        <Button size="sm" className="self-start" onClick={() => setConfirmClean(true)}>
          Approve {count(clean, "clean answer")}
        </Button>
        {cleanDialog}
      </>
    );
  }

  // A viewer reads where drafting stands; the acts are a writer's.
  if (!canWrite)
    return (
      <WhoCan className="text-meta" action="app/rfps/[rfp_id]/drafting/actions.ts draftOneAnswer" act="draft, edit and approve answers" />
    );

  // Draft all is a button, not an override in More (AG-S4).
  const primary = running ? (
    <Button size="sm" variant="outline" pending={pending} onClick={() => call(() => stop(rfpId))}>
      {/* The drafting run's own Spinner; while Stop is pending, the button's takes its place. */}
      {!pending && <Spinner />}
      Stop drafting
    </Button>
  ) : (
    <>
      {remaining > 0 && <DraftAll rfpId={rfpId} remaining={remaining} cost={cost} reads={reads} draftAll={draftAll} />}
      {clean > 0 && (
        <Button size="sm" variant="outline" onClick={() => setConfirmClean(true)}>
          Approve {clean} clean
        </Button>
      )}
    </>
  );

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        {primary}
        {/* Assign owners moved to Plan & assign; More shows only when it holds something. */}
        {(!!lastTime || (clean > 0 && running) || ((!!takeBack || !!putBack) && !running)) && (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="sm" variant="ghost" className="text-muted-foreground" />}>
            More
            <ChevronDown aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-56">
            {lastTime && (
              <DropdownMenuItem onClick={() => !pending && call(() => startFromLastTime(rfpId, actorId))}>
                Start {count(lastTime.ready, "question")} from {lastTime.from}
              </DropdownMenuItem>
            )}
            {clean > 0 && running && (
              <DropdownMenuItem onClick={() => setConfirmClean(true)}>
                Approve {count(clean, "clean answer")}
              </DropdownMenuItem>
            )}
            {takeBack && !running && <DropdownMenuItem onClick={() => setConfirmTakeBack(true)}>Take back the first drafts…</DropdownMenuItem>}
            {putBack && !running && (
              <DropdownMenuItem onClick={() => !pending && call(() => putBack.run(rfpId))}>
                Put back {count(putBack.changes, "first-draft change")}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        )}
      </div>
      {scope && !running && remaining > 0 && <p className="text-pretty text-meta text-tertiary">{scope}</p>}
      {cleanDialog}
      {takeBackDialog}
    </div>
  );
}

/**
 * Draft all spends money, so it asks with the estimate before it starts. Answers' list and the
 * Document's top line (change 11) press the same act.
 */
export function DraftAll({
  rfpId,
  remaining,
  cost,
  reads,
  draftAll,
}: {
  rfpId: string;
  remaining: number;
  cost?: string | null;
  reads?: React.ReactNode;
  draftAll: Run;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState(false);
  const run = () =>
    start(async () => {
      const r = await draftAll(rfpId);
      if (r.ok) toast(r.message);
      else toast.error(r.message);
      setAsking(false);
      router.refresh();
    });
  return (
    <>
      {/* D-4: one control, one weight. Draft this answer is the page's primary; the batch act is a secondary, with its price on hover and in the question it asks. */}
      <Tip text={cost ? `Spends ${cost}` : null}>
        <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
          Draft all {remaining}
        </Button>
      </Tip>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Draft all {remaining}?</AlertDialogTitle>
            <AlertDialogDescription>
              {cost ? `This spends ${cost}. ` : ""}Every question not drafted yet gets one, and the checks read each draft as it lands. Nothing is approved.
              {reads && <> {reads}</>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button pending={pending} onClick={run}>
              Draft {remaining}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
