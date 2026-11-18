"use client";

import { CHECKBOX } from "@/components/tsi/human-act";
import { FileSearch } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { formatDateTime } from "@/components/rfp/dates";
import { Button } from "@/components/ui/button";
import type { AddendumImpact } from "@/lib/ingest/addendum-impact";
import { ADDENDUM_DATE_WORDS } from "@/lib/ingest/addendum-dates";
import { useZone } from "@/components/shell/zone";
import { rowsAsWords } from "@/lib/text/rich";

/** A row's words, a buyer's table as its rows' words (D-407), cut at 280 characters. */
const clipWords = (text: string) => {
  const words = rowsAsWords(text);
  return words.length > 280 ? `${words.slice(0, 280)}…` : words;
};



const day = (iso: string | null) =>
  iso ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "not set";
/** "10:00:00" → "10:00 AM", the time the addendum states, on the RFP's clock. */
const clock = (hms: string) => new Date(`2000-01-01T${hms}Z`).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });

/**
 * D-032. Package › Files: each file added after the questions were read, checked against them.
 * The questions it names and any date it moves are listed with a tick box; the person unticks
 * what doesn't hold and marks the file checked. Answers already drafted default to going back.
 * D-130: what it asks that the RFP lacks is offered to add (questions ticked), and a confirmed
 * instruction it names is offered to reopen in the mandatory-requirements list.
 */
export function AddendumCheck({
  impacts,
  check,
}: {
  impacts: AddendumImpact[];
  check: (package_item_id: string, formData: FormData) => Promise<{ ok: boolean; message: string }>;
}) {
  const zone = useZone();
  const [pending, start] = useTransition();
  // The file being marked, so only its button shows the Spinner.
  const [marking, setMarking] = useState<string | null>(null);
  if (!impacts.length) return null;
  return (
    <section aria-labelledby="addenda-h" className="flex flex-col gap-2 rounded-sm border border-border bg-surface px-3 py-2.5">
      <h3 id="addenda-h" className="flex items-center gap-2 text-table font-semibold">
        <FileSearch aria-hidden className="size-3.5 text-muted-foreground" />
        {impacts.length === 1 ? "Check what this file changes" : `Check what these ${impacts.length} files change`}
      </h3>
      {impacts.map((a) => (
        <form
          key={a.package_item_id}
          className="flex flex-col gap-2 border-t border-border pt-2 text-table first-of-type:border-t-0 first-of-type:pt-0"
          action={(fd) => {
            setMarking(a.package_item_id);
            start(async () => {
              const r = await check(a.package_item_id, fd);
              toast(r.message);
            });
          }}
        >
          <p className="text-pretty">
            <b className="font-semibold break-all">{a.name}</b> <span className="text-muted-foreground">arrived {formatDateTime(a.added_at, zone)}, after the questions were read.</span>{" "}
            {a.mentions.length === 0 && a.dates.length === 0 && a.added.length === 0 && a.rechecks.length === 0 && <span className="text-muted-foreground">It names no question and moves no date. Read it, then mark it checked.</span>}
          </p>
          {a.dates.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {a.dates.map((d) => (
                <li key={d.field}>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" name="date" value={d.field} defaultChecked className={`${CHECKBOX} mt-px`} />
                    <span className="grid gap-0.5 text-pretty">
                      <span>
                        Move the {ADDENDUM_DATE_WORDS[d.field]} from {day(d.current)} to <b className="font-semibold">{day(d.proposed)}{d.time ? `, ${clock(d.time)}` : ""}</b>
                      </span>
                      <span className="text-meta text-muted-foreground">{d.excerpt}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {a.mentions.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {a.mentions.map((m) => {
                const canSend = !!m.response_item_id && m.answer_status !== "needs_source";
                return (
                  <li key={m.requirement_id}>
                    <label className="flex items-start gap-2">
                      {canSend ? (
                        <input type="checkbox" name="send_back" value={m.requirement_id} defaultChecked className={`${CHECKBOX} mt-px`} />
                      ) : (
                        <span aria-hidden className="size-4 shrink-0" />
                      )}
                      <span className="grid gap-0.5 text-pretty">
                        <span>
                          <span className="font-mono">{m.label}</span>{" "}
                          <span className="text-muted-foreground">
                            {canSend ? "Send back" : m.response_item_id ? "Already back with its drafter" : "Not drafted yet, so the draft will read it"}
                          </span>
                        </span>
                        <span className="text-meta text-muted-foreground">
                          {m.by === "jev" && <span className="text-foreground">Does not name the question; the fact checker reads it as changing it. </span>}
                          {m.excerpt}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {a.added.length > 0 && (
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1 text-muted-foreground">{a.added.length === 1 ? "It asks one thing the RFP does not have yet" : `It asks ${a.added.length} things the RFP does not have yet`}</legend>
              <ul className="flex flex-col gap-1.5">
                {a.added.map((q) => (
                  <li key={q.key}>
                    <label className="flex items-start gap-2">
                      <input type="checkbox" name="add" value={q.key} defaultChecked={q.kind === "question"} className={`${CHECKBOX} mt-px`} />
                      <span className="grid gap-0.5 text-pretty">
                        <span>
                          Add {q.source_label && <><span className="font-mono">{q.source_label}</span>{" "}</>}
                          <span className="text-muted-foreground">
                            as {q.kind === "question" ? "a question" : "an instruction"}
                            {q.mandatory_level === "mandatory" ? ", mandatory" : ""}
                          </span>
                        </span>
                        <span className="text-meta text-muted-foreground">{clipWords(q.requirement_text)}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}
          {a.rechecks.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {a.rechecks.map((r) => (
                <li key={r.requirement_id}>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" name="reopen" value={r.requirement_id} defaultChecked className={`${CHECKBOX} mt-px`} />
                    <span className="grid gap-0.5 text-pretty">
                      <span>
                        <span className="font-mono">{r.label}</span> <span className="text-muted-foreground">Reopen it on the list of mandatory requirements. It was met by &ldquo;{r.how}&rdquo;.</span>
                      </span>
                      <span className="text-meta text-muted-foreground">{r.excerpt}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <div>
            <Button type="submit" size="sm" variant="outline" disabled={pending && marking !== a.package_item_id} pending={pending && marking === a.package_item_id}>
              Mark checked
            </Button>
          </div>
        </form>
      ))}
    </section>
  );
}
