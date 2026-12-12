---------------------------- MODULE RfpRowsLock ----------------------------
(***************************************************************************)
(* D-604. One read of an RFP's requirement rows at a time, held by the job  *)
(* queue. Each action is one stretch of code between two awaits.          *)
(* Names follow the code:                                                  *)
(*   src/lib/chain/queue.ts        claimNext, readingRfps, interruptStale,  *)
(*                                 enqueueOnce, startWorker                 *)
(*   src/lib/chain/rows-lease.ts   stillHoldsRows                          *)
(*   src/lib/ingest/passages/ocr-job.ts  SCAN_ROWS_KIND, readScanRows,      *)
(*                                 readScansThatWaited, deferredFiles       *)
(*   src/lib/chain/steps.ts        runStep, ROWS_STEPS                     *)
(* Jobs are rows of the jobs table: "rr" is a person's Read again, Scans    *)
(* are scan_rows rows. A run is one attempt of a job; a stalled run keeps   *)
(* going after the queue swept its row, as a worker whose event loop        *)
(* stalled past STALE_MS does.                                             *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Files,       \* the RFP's scanned files
          Scans,       \* scan_rows rows the queue can hold over the run
          Fence,       \* TRUE: stillHoldsRows before each write
          ClaimLock,   \* TRUE: claimNext skips a rows job while another runs
          Recover      \* TRUE: startWorker's recover puts a waiting file's read in line

Jobs == {"rr"} \cup Scans
Attempts == 1..2

VARIABLES ocr,      \* file -> "none" | "live" | "done"   (its ocr job)
          pending,  \* file -> read_pending on its ocr job
          read,     \* file -> its scanned pages' requirements were read
          st,       \* job -> "none" | "queued" | "running" | "done"   (jobs.status)
          cl,       \* job -> claims so far; the running row's claimed_at
          pc,       \* job -> attempt -> 0 not run, 1 claimed, 2 wrote its first stretch, 3 over
          takes,    \* job -> the files its read takes
          last,     \* the run that wrote the RFP's rows last
          interleaved, \* a run wrote again after another run wrote in between
          crashed,  \* a restart happened (one at most, to keep the state space small)
          stalled   \* a worker stalled past STALE_MS (once at most, for the same reason)

vars == <<ocr, pending, read, st, cl, pc, takes, last, interleaved, crashed, stalled>>

Init ==
  /\ ocr = [f \in Files |-> "none"]
  /\ pending = [f \in Files |-> FALSE]
  /\ read = [f \in Files |-> FALSE]
  /\ st = [j \in Jobs |-> "none"]
  /\ cl = [j \in Jobs |-> 0]
  /\ pc = [j \in Jobs |-> [a \in Attempts |-> 0]]
  /\ takes = [j \in Jobs |-> {}]
  /\ last = <<"none", 0>>
  /\ interleaved = FALSE
  /\ crashed = FALSE
  /\ stalled = FALSE

\* A scan_rows row free to stand for a new one: never queued, or ended with no run of it still going.
Free(s, status, procs) == status[s] \in {"none", "done"} /\ \A a \in Attempts : procs[s][a] \in {0, 3}

\* enqueueOnce(SCAN_ROWS_KIND) on the jobs as `status` and `procs` have them: nothing when a scan_rows row already waits in line.
Enqueued(status, procs) ==
  IF (\E s \in Scans : status[s] = "queued") \/ ~(\E s \in Scans : Free(s, status, procs))
    THEN /\ st' = status /\ pc' = procs /\ UNCHANGED cl
    ELSE \E s \in Scans : /\ Free(s, status, procs)
                         /\ st' = [status EXCEPT ![s] = "queued"]
                         /\ cl' = [cl EXCEPT ![s] = 0]
                         /\ pc' = [procs EXCEPT ![s] = [a \in Attempts |-> 0]]

Upload(f) == /\ ocr[f] = "none" /\ ocr' = [ocr EXCEPT ![f] = "live"]
             /\ UNCHANGED <<pending, read, st, cl, pc, takes, last, interleaved, crashed, stalled>>

(* The ocr job: status succeeded with read_pending, then readScansThatWaited, no await between. *)
OcrDone(f) ==
  /\ ocr[f] = "live"
  /\ ocr' = [ocr EXCEPT ![f] = "done"]
  /\ pending' = [pending EXCEPT ![f] = TRUE]
  /\ Enqueued(st, pc)
  /\ UNCHANGED <<read, takes, last, interleaved, crashed, stalled>>

(* A person presses Read again: startStep enqueues the reread. *)
ReadAgain == /\ st["rr"] = "none" /\ st' = [st EXCEPT !["rr"] = "queued"]
             /\ UNCHANGED <<ocr, pending, read, cl, pc, takes, last, interleaved, crashed, stalled>>

(* claimNext: one IMMEDIATE transaction. readingRfps keeps a rows job off an RFP whose rows a running job holds. *)
Claim(j, a) ==
  /\ st[j] = "queued" /\ cl[j] = a - 1
  /\ ClaimLock => ~(\E k \in Jobs \ {j} : st[k] = "running")
  /\ st' = [st EXCEPT ![j] = "running"]
  /\ cl' = [cl EXCEPT ![j] = a]
  /\ pc' = [pc EXCEPT ![j][a] = 1]
  /\ UNCHANGED <<ocr, pending, read, takes, last, interleaved, crashed, stalled>>

Holds(j, a) == st[j] = "running" /\ cl[j] = a

(* One stretch of the read's writes, between two awaits (a file of decomposeRequirements, the gates, the places).
   stillHoldsRows stops a run that lost its row before it writes. readScanRows writes nothing while another file's
   scanned pages are still being read. The second stretch settles: it clears the flags of the files it read, and a
   reread's runStep then puts the files that waited in line (readScansThatWaited). *)
Write(j, a) ==
  /\ pc[j][a] \in {1, 2}
  /\ IF (Fence /\ ~Holds(j, a)) \/ (j \in Scans /\ pc[j][a] = 1 /\ \E f \in Files : ocr[f] = "live")
       THEN /\ pc' = [pc EXCEPT ![j][a] = 3]
            /\ st' = IF Holds(j, a) THEN [st EXCEPT ![j] = "done"] ELSE st
            /\ UNCHANGED <<read, pending, takes, last, interleaved, cl>>
       ELSE /\ interleaved' = (interleaved \/ (pc[j][a] = 2 /\ last /= <<j, a>>))
            /\ last' = <<j, a>>
            /\ IF pc[j][a] = 1
                 THEN /\ pc' = [pc EXCEPT ![j][a] = 2]
                      /\ takes' = [takes EXCEPT ![j] = IF j \in Scans THEN {f \in Files : pending[f]} ELSE {}]
                      /\ UNCHANGED <<read, pending, st, cl>>
                 ELSE /\ read' = [f \in Files |-> read[f] \/ f \in takes[j]]
                      /\ pending' = [f \in Files |-> pending[f] /\ f \notin takes[j]]
                      /\ UNCHANGED takes
                      /\ LET done == IF Holds(j, a) THEN [st EXCEPT ![j] = "done"] ELSE st
                             after == [pc EXCEPT ![j][a] = 3]
                         IN IF j = "rr" /\ \E f \in Files : pending'[f]
                              THEN Enqueued(done, after)
                              ELSE /\ st' = done /\ pc' = after /\ UNCHANGED cl
  /\ UNCHANGED <<ocr, crashed, stalled>>

(* interruptStale sweeps a row whose worker stalled past STALE_MS: back in line, while its run still goes. *)
Stall(j) ==
  /\ ~stalled /\ stalled' = TRUE
  /\ st[j] = "running" /\ cl[j] < 2
  /\ st' = [st EXCEPT ![j] = "queued"]
  /\ UNCHANGED <<ocr, pending, read, cl, pc, takes, last, interleaved, crashed>>

(* A deploy or crash: every run stops; startWorker sweeps the running rows back in line and runs each kind's recover. *)
Restart ==
  /\ ~crashed /\ crashed' = TRUE
  /\ ocr' = [f \in Files |-> IF ocr[f] = "live" THEN "none" ELSE ocr[f]]
  /\ LET stopped == [j \in Jobs |-> [a \in Attempts |-> IF pc[j][a] = 0 THEN 0 ELSE 3]]
         swept == [j \in Jobs |-> IF st[j] = "running" /\ cl[j] < 2 THEN "queued" ELSE IF st[j] = "running" THEN "done" ELSE st[j]]
     IN IF Recover /\ \E f \in Files : pending[f]
          THEN Enqueued(swept, stopped)
          ELSE /\ st' = swept /\ pc' = stopped /\ UNCHANGED cl
  /\ UNCHANGED <<pending, read, takes, last, interleaved, stalled>>

Next ==
  \/ \E f \in Files : Upload(f) \/ OcrDone(f)
  \/ ReadAgain \/ Restart
  \/ \E j \in Jobs : Stall(j) \/ \E a \in Attempts : Claim(j, a) \/ Write(j, a)

Fair == /\ \A f \in Files : WF_vars(OcrDone(f))
        /\ \A j \in Jobs, a \in Attempts : WF_vars(Claim(j, a)) /\ WF_vars(Write(j, a))

Spec == Init /\ [][Next]_vars /\ Fair

(* Safety: two reads' writes of the RFP's rows never interleave (State of Minnesota, D-374: FOREIGN KEY constraint failed). *)
OneWriter == ~interleaved

(* Liveness: every scanned file whose pages are in has its requirements read, a restart in between included. *)
NoneForgotten == \A f \in Files : (ocr[f] = "done") ~> read[f]
=============================================================================
