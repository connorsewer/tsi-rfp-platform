"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { FormError } from "@/components/tsi/form-error";
import { Button } from "@/components/ui/button";
import { LinkBox } from "@/components/write/link-box";
import { ActBar, DetailScroll } from "./act-parts";

export interface RemindItem {
  person_id: string;
  name: string;
  /** The message, word for word, as it will be copied. */
  text: string;
  asks: Array<{ rfp_name: string; what: string; due: string; overdue: boolean }>;
  /** "You copied the reminder on Mon, Oct 26 at 1:10 PM." while the row rests. */
  copied: string | null;
  /** They have an expert link that opens; without one the message says a new one is coming. */
  linkOpens: boolean;
}

type CopyAct = (fd: FormData) => Promise<{ ok: boolean; message: string }>;
type Packet = { path: string; expires_at: string; reviewer: string; emailed_to: string | null };
type LinkAct = (fd: FormData) => Promise<{ ok: boolean; message: string; packets?: Packet[] }>;

/**
 * D-304. A reminder to an expert, on Today: the message the person copies and sends themselves (the app sends
 * nothing), which asks it covers, and at most one other act, a new expert link. Copying records it, and the row
 * rests for a day under Waiting on others, where Remind again copies it again at once.
 */
export function ExpertRemind({ items, head, actor, copy, make }: { items: RemindItem[]; head: React.ReactNode; actor: string; copy: CopyAct; make: LinkAct }) {
  const one = items.length === 1 ? items[0] : null;
  return (
    <>
      <DetailScroll>
        {head}
        <div className="mt-4 flex flex-col divide-y divide-border">
          {/* One primary per pane: only the first reminder's act is filled. */}
          {items.map((it, k) => (
            <Reminder key={it.person_id} item={it} copy={copy} make={make} inline={!one} lead={k === 0} />
          ))}
        </div>
      </DetailScroll>
      {one && (
        <ActBar actor={actor} note="Nothing is sent. Paste it into your own email or text message.">
          {/* A stopped link: the new link is the one primary, so the copy waits second. */}
          <CopyButton item={one} copy={copy} quiet={!one.linkOpens} />
        </ActBar>
      )}
    </>
  );
}

function CopyButton({ item, copy, quiet }: { item: RemindItem; copy: CopyAct; quiet?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      variant={quiet ? "outline" : "default"}
      className="pointer-coarse:min-h-11"
      pending={pending}
      onClick={() =>
        start(async () => {
          try {
            await navigator.clipboard.writeText(item.text);
          } catch {
            // Without the copy, nothing is recorded: the person selects the words by hand.
            return void toast.error("The browser did not let Signet copy the text. Select the message and copy it yourself.");
          }
          const fd = new FormData();
          fd.set("person_id", item.person_id);
          const r = await copy(fd);
          if (!r.ok) return void toast.error(r.message);
          toast(r.message);
          router.refresh();
        })
      }
    >
      {item.copied ? "Remind again" : "Copy reminder"}
    </Button>
  );
}

function Reminder({ item, copy, make, inline, lead }: { item: RemindItem; copy: CopyAct; make: LinkAct; inline: boolean; lead: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [made, setMade] = useState<Packet[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const newLink = () =>
    start(async () => {
      setError(null);
      const fd = new FormData();
      fd.set("person_id", item.person_id);
      const r = await make(fd);
      if (!r.ok) return setError(r.message);
      setMade(r.packets ?? []);
      router.refresh();
    });
  const copyRow = inline && (
    <div>
      <CopyButton item={item} copy={copy} quiet={!lead || !item.linkOpens} />
    </div>
  );
  return (
    <section aria-label={`Reminder for ${item.name}`} className={`flex flex-col gap-3 ${inline ? "py-4 first:pt-0" : ""}`}>
      {inline && (
        <div className="flex flex-col gap-1">
          <h3 className="text-body font-semibold">{item.name}</h3>
          {item.copied && <p className="text-table text-muted-foreground">{item.copied}</p>}
        </div>
      )}
      {!inline && item.copied && <p className="text-table text-muted-foreground">{item.copied}</p>}
      <ul className="flex flex-col gap-1 text-table">
        {item.asks.map((a, k) => (
          <li key={k} className="text-pretty">
            <span className="text-muted-foreground">{a.rfp_name} · </span>
            {a.what}
            <span className="text-muted-foreground">
              {" · "}
              {a.overdue ? "was due by" : "due by"} {a.due}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-1.5">
        <p className="text-table">The message</p>
        <p className="rounded-sm bg-surface-subtle p-3 text-table leading-5 whitespace-pre-wrap text-pretty select-all">{item.text}</p>
      </div>
      {item.linkOpens && copyRow}
      {made ? (
        made.map((p) => <LinkBox key={p.path} path={p.path} expiresAt={p.expires_at} who={p.reviewer} emailedTo={p.emailed_to} desk />)
      ) : (
        <div className="flex flex-col items-start gap-1.5 border-t border-border pt-3">
          <p className="text-meta text-pretty text-muted-foreground">
            {item.linkOpens
              ? `If ${item.name} lost their link, make a new one. The old link stops working on every RFP. The new link shows everything waiting for them, and their answers are kept. You see the new link only once, so copy it.`
              : `${item.name}'s link has stopped working. First make a new link, then send it with the reminder. The new link shows everything waiting for them, and their answers are kept. You see it only once, so copy it.`}
          </p>
          <Button variant={lead && !item.linkOpens ? "default" : "outline"} size="sm" className="pointer-coarse:min-h-11" pending={pending} onClick={newLink}>
            Make a new link
          </Button>
          {error && <FormError>{error}</FormError>}
        </div>
      )}
      {!item.linkOpens && copyRow}
    </section>
  );
}
