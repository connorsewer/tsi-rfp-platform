"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { label } from "@/components/rfp/labels";
import { ActFooter, FIELD_LABEL, HELP, LEGEND, RADIO, choiceClass, submitOnModEnter, typingInField } from "@/components/tsi/human-act";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { ENTITY } from "@/lib/domain/enums";
import { RFP_LINES, splitSuggestedLine } from "@/lib/rfp/entity";
import { CLOSING_OUTCOMES, INTAKE_OUTCOMES } from "@/lib/intake/outcomes";
import { classify, convert, review } from "@/app/intake/actions";

const SUGGESTED = "inline-flex h-[18px] items-center rounded-xs border border-dashed border-border-strong bg-surface px-1 text-[11px] font-normal whitespace-nowrap text-muted-foreground";
const SELECT = "h-8 w-full rounded-sm border border-input bg-surface px-2 text-[13px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus";

/** AI-TASK-001 on demand. One model call; routing never waits on it. C runs it. */
export function ClassifyButton({ intake_event_id }: { intake_event_id: string }) {
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);
  const router = useRouter();

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typingInField(e.target)) return;
      if ((e.target as HTMLElement | null)?.closest?.("[role=dialog]")) return;
      if (e.key.toLowerCase() === "c") {
        e.preventDefault();
        document.getElementById("run-classifier")?.click();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      <Button
        id="run-classifier"
        type="button"
        variant="outline"
        disabled={pending}
        aria-busy={pending}
        onClick={() =>
          start(async () => {
            setNotice(null);
            const r = await classify(intake_event_id);
            if (!r.ok) setNotice(r.error ?? "The classifier didn't run.");
            else if (r.notice) setNotice(r.notice);
            else toast("Classified. The reading is a suggestion; you still pick the outcome.");
            router.refresh();
          })
        }
      >
        {pending && <LoaderCircle aria-hidden className="animate-spin" />}
        {pending ? "Classifying" : "Run classifier"}
        {!pending && <KbdHint>C</KbdHint>}
      </Button>
      {notice && (
        <span role="status" className="text-[13px] text-pretty text-muted-foreground">
          {notice}
        </span>
      )}
    </span>
  );
}

/**
 * intake.md "Record an outcome", HumanActForm shape. No outcome is preselected; the
 * classifier's suggestion is a dashed mark; closing needs a reason. 1 to 4 pick.
 */
export function OutcomeForm({ intake_event_id, actorName = "Nikki Parker", suggested }: { intake_event_id: string; actorName?: string; suggested: string | null }) {
  const ids = useId();
  const [outcome, setOutcome] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const closing = CLOSING_OUTCOMES.includes(outcome);
  const missing = !outcome ? "Choose an outcome." : closing && !reason.trim() ? "Say why it's closed." : null;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typingInField(e.target)) return;
      if ((e.target as HTMLElement | null)?.closest?.("[role=dialog]")) return;
      const n = Number(e.key);
      if (n >= 1 && n <= INTAKE_OUTCOMES.length) {
        e.preventDefault();
        setOutcome(INTAKE_OUTCOMES[n - 1].value);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <form
      id="outcome-form"
      className="flex flex-col gap-4"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (missing || pending) return;
        const fd = new FormData();
        fd.set("intake_event_id", intake_event_id);
        fd.set("review_outcome", outcome);
        fd.set("reason", reason.trim());
        setError(null);
        start(async () => {
          const r = await review(fd);
          if (!r.ok) {
            setError(r.error ?? "The outcome wasn't recorded.");
            return;
          }
          toast(`Recorded: ${INTAKE_OUTCOMES.find((o) => o.value === outcome)?.label.toLowerCase()}.`);
          setReason("");
          router.refresh();
        });
      }}
    >
      <fieldset>
        <legend className={LEGEND}>Outcome</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {INTAKE_OUTCOMES.map((o, i) => (
            <label key={o.value} className={choiceClass(outcome === o.value)}>
              <input type="radio" name="intake_outcome" value={o.value} checked={outcome === o.value} onChange={() => setOutcome(o.value)} className={RADIO} />
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {o.value === suggested && <span className={SUGGESTED}>suggested</span>}
              <kbd className="kbd">{i + 1}</kbd>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-reason`} className={FIELD_LABEL}>
          Reason {!closing && <span className="font-normal text-muted-foreground">(optional)</span>}
        </label>
        <p className={HELP}>{closing ? "Required when you close an item." : "Kept on the record with your name."}</p>
        <Textarea id={`${ids}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className="min-h-14" placeholder={closing ? "Why this isn't worth tracking" : "Anything the next person should know"} />
      </div>
      <ActFooter act="Record outcome" actorName={actorName} pending={pending} missing={missing} error={error} />
    </form>
  );
}

/** intake.md "Convert to RFP": the one outcome that creates a record, so it asks for the record's fields. V opens it. */
export function ConvertSheet({
  intake_event_id,
  actorName = "Nikki Parker",
  suggested,
}: {
  intake_event_id: string;
  actorName?: string;
  suggested: { rfp_name: string; issuer_name: string; line_of_business: string | null };
}) {
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(suggested.rfp_name);
  const [issuer, setIssuer] = useState(suggested.issuer_name);
  const [solicitation, setSolicitation] = useState("");
  const split = splitSuggestedLine(suggested.line_of_business);
  const [lob, setLob] = useState(split.lob);
  const [entity, setEntity] = useState<string>(split.entity);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const missing = !name.trim() ? "Name the RFP." : !issuer.trim() ? "Name the issuer." : !lob ? "Pick a line of business." : !reason.trim() ? "Say why this needs a record." : null;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typingInField(e.target)) return;
      if (e.key.toLowerCase() === "v" && !open) {
        e.preventDefault();
        setOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const tag = (on: boolean) => on && <span className={SUGGESTED}>suggested</span>;

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        Convert to RFP <KbdHint>V</KbdHint>
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full sm:max-w-md">
          <SheetHeader>
            <SheetTitle>Convert to an RFP</SheetTitle>
            <SheetDescription>Prefilled from the system&rsquo;s reading. What you submit is what the record says.</SheetDescription>
          </SheetHeader>
          <form
            id={`${ids}-form`}
            className="flex flex-col gap-3 overflow-y-auto px-4"
            onKeyDown={submitOnModEnter}
            onSubmit={(e) => {
              e.preventDefault();
              if (missing || pending) return;
              const fd = new FormData();
              fd.set("intake_event_id", intake_event_id);
              fd.set("rfp_name", name.trim());
              fd.set("issuer_name", issuer.trim());
              fd.set("solicitation_number", solicitation.trim());
              fd.set("line_of_business", lob);
              fd.set("entity", entity);
              fd.set("reason", reason.trim());
              setError(null);
              start(async () => {
                const r = await convert(fd);
                if (!r.ok) {
                  setError(r.error ?? "The RFP wasn't created.");
                  return;
                }
                setOpen(false);
                toast("RFP created. The files moved into its package.");
                router.push(`/rfps/${r.rfp_id}`);
              });
            }}
          >
            <label className="flex flex-col gap-1.5">
              <span className={`${FIELD_LABEL} flex items-center gap-2`}>RFP name {tag(name === suggested.rfp_name && !!name)}</span>
              <Input value={name} onChange={(e) => setName(e.target.value)} className="h-8" autoComplete="off" />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className={`${FIELD_LABEL} flex items-center gap-2`}>Issuer {tag(issuer === suggested.issuer_name && !!issuer)}</span>
              <Input value={issuer} onChange={(e) => setIssuer(e.target.value)} className="h-8" autoComplete="off" />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className={FIELD_LABEL}>
                Solicitation number <span className="font-normal text-muted-foreground">(optional)</span>
              </span>
              <Input value={solicitation} onChange={(e) => setSolicitation(e.target.value)} className="h-8 font-mono" autoComplete="off" />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className={`${FIELD_LABEL} flex items-center gap-2`}>Line of business {tag(!!lob && lob === suggested.line_of_business)}</span>
              <select value={lob} onChange={(e) => setLob(e.target.value)} className={SELECT}>
                <option value="" disabled>
                  Choose one
                </option>
                {RFP_LINES.map((l) => (
                  <option key={l} value={l}>
                    {label(l)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5">
              <span className={`${FIELD_LABEL} flex items-center gap-2`}>Entity {tag(suggested.line_of_business === "TSI_CANADA" && entity === "TSI_CANADA")}</span>
              <select value={entity} onChange={(e) => setEntity(e.target.value)} className={SELECT}>
                {ENTITY.map((x) => (
                  <option key={x} value={x}>
                    {label(x)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5">
              <span className={FIELD_LABEL}>Why this needs a record</span>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className="min-h-16" placeholder="Inside ARM's footprint and the questions deadline is next week" />
            </label>
            {error && (
              <p role="alert" className="text-[13px] text-gov-contradicts">
                {error}
              </p>
            )}
          </form>
          <SheetFooter>
            <ActFooterShim formId={`${ids}-form`} actorName={actorName} pending={pending} missing={missing} />
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}

/** ActFooter outside its form: the button submits the form by id. */
function ActFooterShim({ formId, actorName, pending, missing }: { formId: string; actorName: string; pending: boolean; missing: string | null }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="submit" form={formId} disabled={!!missing || pending} aria-busy={pending}>
        {pending && <LoaderCircle aria-hidden className="animate-spin" />}
        Create the RFP
        <KbdHint onDark>⌘↵</KbdHint>
      </Button>
      <span className="text-xs text-muted-foreground">
        Records as <b className="font-medium text-foreground">{actorName}</b>
        {missing ? ` · ${missing}` : ""}
      </span>
    </div>
  );
}

