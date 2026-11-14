"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { TextLink } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { ActBar, DetailScroll } from "./act-parts";

type CopyAct = (fd: FormData) => Promise<{ ok: boolean; message: string }>;

/**
 * D-409. A reminder to a department, on Today: the message the person copies and sends themselves (Signet sends
 * nothing) and the items it covers. Copying records it, and the line rests for a day under Waiting on others.
 */
export function DepartmentRemind({
  departmentId,
  name,
  head,
  items,
  text,
  copied,
  copy,
}: {
  departmentId: string;
  name: string;
  head: React.ReactNode;
  items: Array<{ id: string; rfp_name: string; label: string; due: string | null; late: boolean }>;
  /** The message, word for word, as it will be copied. */
  text: string;
  copied: string | null;
  copy: CopyAct;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <>
      <DetailScroll>
        {head}
        <div className="mt-4 flex flex-col gap-3">
          {copied && <p className="text-table text-muted-foreground">{copied}</p>}
          <ul className="flex flex-col gap-1 text-table">
            {items.map((it) => (
              <li key={it.id} className="text-pretty">
                <span className="text-muted-foreground">{it.rfp_name} · </span>
                Gate {it.label}
                {it.due && <span className={it.late ? "text-destructive" : "text-muted-foreground"}> · {it.due}</span>}
              </li>
            ))}
          </ul>
          <div className="flex flex-col gap-1.5">
            <p className="text-table">The message</p>
            <p className="rounded-sm bg-surface-subtle p-3 text-table leading-5 whitespace-pre-wrap text-pretty select-all">{text}</p>
          </div>
          <TextLink href={`/people/departments/${departmentId}`} className="self-start text-table">
            Open {name}
          </TextLink>
        </div>
      </DetailScroll>
      <ActBar actor={name} note="Nothing is sent. Paste it into your own email or Teams message.">
        <Button
          pending={pending}
          onClick={() =>
            start(async () => {
              try {
                await navigator.clipboard.writeText(text);
              } catch {
                return void toast.error("The browser did not let Signet copy the text. Select the message and copy it yourself.");
              }
              const fd = new FormData();
              fd.set("department_id", departmentId);
              const r = await copy(fd);
              if (!r.ok) return void toast.error(r.message);
              toast(r.message);
              router.refresh();
            })
          }
        >
          {copied ? "Remind again" : "Copy reminder"}
        </Button>
      </ActBar>
    </>
  );
}
