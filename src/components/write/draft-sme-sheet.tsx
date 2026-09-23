"use client";

import { LoaderCircle } from "lucide-react";
import { useId, useState } from "react";
import { label } from "@/components/rfp/labels";
import { useActSubmit, type ActResult } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";

const SELECT = "h-8 w-full rounded-sm border border-input bg-surface px-2 text-[13px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus";

/**
 * write-sme.md header act: a question not tied to a drafter's open question. One model
 * call drafts the body; the question then waits for dispatch approval. Nothing sends.
 */
export function DraftSmeSheet({
  rfpId,
  requirements,
  domains,
  draft,
}: {
  rfpId: string;
  requirements: Array<{ id: string; label: string }>;
  domains: string[];
  draft: (rfp_id: string, fd: FormData) => Promise<ActResult>;
}) {
  const [open, setOpen] = useState(false);
  const [requirement, setRequirement] = useState("");
  const [domain, setDomain] = useState("");
  const [question, setQuestion] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const { pending, run } = useActSubmit(rfpId, draft, () => {
    setOpen(false);
    setQuestion("");
  });
  const missing = !requirement ? "Choose the requirement." : !domain ? "Pick the domain that owns this question." : !question.trim() ? "Say what you need to know." : null;

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        Draft SME question
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full sm:max-w-md">
          <SheetHeader>
            <SheetTitle>Draft SME question</SheetTitle>
            <SheetDescription>One model call writes the question. It then waits for your dispatch approval; nothing is sent.</SheetDescription>
          </SheetHeader>
          <form
            id={`${ids}-form`}
            className="flex flex-col gap-3 px-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (missing || pending) return;
              const fd = new FormData();
              fd.set("requirement_id", requirement);
              fd.set("domain", domain);
              fd.set("open_question", question.trim());
              run(fd, setError);
            }}
          >
            <label className="flex flex-col gap-1.5 text-[13px] font-medium">
              Question
              <select value={requirement} onChange={(e) => setRequirement(e.target.value)} className={SELECT}>
                <option value="" disabled>
                  Choose one
                </option>
                {requirements.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-[13px] font-medium">
              Subject area
              <select value={domain} onChange={(e) => setDomain(e.target.value)} className={SELECT}>
                <option value="" disabled>
                  Choose one
                </option>
                {domains.map((d) => (
                  <option key={d} value={d}>
                    {label(d)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-[13px] font-medium">
              What do you need to know?
              <Textarea value={question} onChange={(e) => setQuestion(e.target.value)} className="min-h-20 font-normal" placeholder="Does MFA cover every administrative account?" />
            </label>
            {error && (
              <p role="alert" className="text-[13px] text-gov-contradicts">
                {error}
              </p>
            )}
          </form>
          <SheetFooter className="flex-row items-center gap-3">
            <Button type="submit" form={`${ids}-form`} disabled={!!missing || pending} aria-busy={pending}>
              {pending && <LoaderCircle aria-hidden className="animate-spin" />}
              {pending ? "Drafting the question" : "Draft SME question"}
            </Button>
            {missing && <span className="text-xs text-muted-foreground">{missing}</span>}
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}
