"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Card } from "@/components/tsi/card";
import { FormError } from "@/components/tsi/form-error";
import { Button, buttonVariants } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { DocItem } from "@/lib/review/expert-document-view";
import { saveDocumentAnswerAction } from "./actions";
import { DocumentFiles } from "./document-files";

/**
 * D-412. The expert's page for a form sent to fill in: download its pages (the fill-in boxes kept),
 * upload the completed copy, which is the page's one main act. Signet keeps the copy and does not read
 * it. "I cannot fill this in" is D-455's reply: the expert says who should, and the sender sees it on
 * the form's row.
 */
export function FormAnswer({
  token,
  documentId,
  title,
  sender,
  due,
  form,
  item,
  files,
  closed,
  locked,
}: {
  token: string;
  documentId: string;
  title: string;
  sender: string;
  due: string | null;
  form: { pages: string; file: string } | null;
  item: DocItem;
  files: Array<{ id: string; name: string }>;
  closed: { by: string; on: string } | null;
  locked?: boolean;
}) {
  const router = useRouter();
  const readOnly = !!closed || !!locked || !item.open;
  const [declining, setDeclining] = useState(false);
  const [who, setWho] = useState(item.verdict === "not_ours" ? (item.answer ?? "") : "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const said = item.verdict === "not_ours";

  const decline = () => {
    setError(null);
    if (!who.trim()) return setError("Say who should fill it in: a name or a team.");
    start(async () => {
      const r = await saveDocumentAnswerAction(token, documentId, item.sme_question_id, who.trim(), "not_ours").catch(() => ({ ok: false, message: "It did not save. Check your connection, then try again." }));
      if (!r.ok) return setError(r.message);
      setDeclining(false);
      router.refresh();
    });
  };

  return (
    <Card bodyClassName="flex flex-col gap-3 p-4">
      <h1 className="text-title font-semibold text-pretty">{title}</h1>
      <p className="text-body text-pretty">
        Fill in {form ? `${form.pages} of ${form.file}` : "the form"}, sign where it asks, and upload the completed copy.
        {due ? ` Due ${due}.` : ""}
      </p>
      {closed && (
        <p className="text-table text-muted-foreground">
          {closed.by} took this form back on {closed.on}, so it takes no copy now. Ask them if something needs to change.
        </p>
      )}
      {said && !declining && (
        <p className="text-table text-pretty">
          <b className="font-semibold">You said this form is not yours to fill in.</b> {item.answer?.trim()}. {sender} sees it.
        </p>
      )}
      {files.length > 0 && !said && <p className="text-table font-semibold">Thanks. {sender} has your copy.</p>}
      <div className="flex flex-wrap items-start gap-2">
        {!closed && (
          <a href={`/r/${encodeURIComponent(token)}/document/${encodeURIComponent(documentId)}/pages`} className={cn(buttonVariants({ variant: "outline" }), "min-h-11 sm:min-h-9")}>
            Download {form?.pages ?? "the form"}
          </a>
        )}
        {!readOnly && !declining && !said && (
          <Button type="button" variant="secondary" className="min-h-11 sm:min-h-9" onClick={() => setDeclining(true)}>
            I cannot fill this in
          </Button>
        )}
      </div>
      <DocumentFiles token={token} documentId={documentId} files={files} readOnly={!!closed || !!locked} sender={sender} label="Upload completed copy" primary />
      {declining && (
        <div className="flex flex-col gap-2">
          <label htmlFor={`who-${item.sme_question_id}`} className="text-meta font-semibold">
            Who should fill it in?
          </label>
          <Textarea id={`who-${item.sme_question_id}`} value={who} onChange={(e) => setWho(e.target.value)} placeholder="A name or a team. For example: Finance, Sam." rows={2} aria-invalid={!!error || undefined} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" className="min-h-11 sm:min-h-9" onClick={decline} pending={pending}>
              Tell {sender}
            </Button>
            <Button type="button" variant="ghost" className="min-h-11 sm:min-h-9" onClick={() => setDeclining(false)} disabled={pending}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {error && <FormError inline>{error}</FormError>}
    </Card>
  );
}
