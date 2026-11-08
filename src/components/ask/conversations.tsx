"use client";

import { Ellipsis, History, Pin, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { FormError } from "@/components/tsi/form-error";
import { Segmented } from "@/components/tsi/sub-nav";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { monthDay } from "@/lib/format/date";
import { cn } from "@/lib/utils";
import type { ConversationItem, ConversationView } from "@/lib/ask/conversations";
import { KEEP_DAYS } from "@/lib/ask/keep";

export const PINNED_EMPTY = `None pinned. Pin one from its menu to keep it past ${KEEP_DAYS} days.`;

/**
 * D-188: Conversations, where the History button opens. A search over the person's own
 * conversations (titles and the questions in them), three views (This RFP on an RFP's pages,
 * Pinned, Recent) and, on each row, Rename, Pin, Share (D-190) and Delete. It adds no live region (the panel keeps
 * its one), no tablist (the views are a Segmented control) and no disabled control: a delete that
 * must wait says why in the menu instead. At full size with room the same list stands as the
 * workspace's left column, `ConversationsColumn`, and the History button isn't drawn.
 */

type Item = ConversationItem;

/** The sentence a held delete shows in the row's menu, in place of Delete. */
export const HELD_LINE: Record<NonNullable<Item["held"]>, string> = {
  running: "Signet is still working in it: delete it once that finishes.",
  card: "Its card on Needs you is still waiting: decide it first.",
};
/** What Share says once the link is on the clipboard. */
export const SHARED_LINE = "Link copied. Teammates who open it see this conversation as you saw it, read only.";

/**
 * The link Share copies: Ask open on the conversation over Today, the page everyone signed in
 * has, and one that never moves on arrival (an RFP's own address lands on its stage and keeps only
 * its act's query). Never the page the sharer happened to be on, which could be one only their role
 * sees. The link is no key: every read is checked as its reader.
 */
export function shareLink(conversation_id: string, origin: string): string {
  return `${origin}/today?ask=${encodeURIComponent(conversation_id)}`;
}

export const DELETE_LINE = "Delete this conversation? Its words go and cannot be brought back; what it changed stays on Activity.";

const ICON_BUTTON = "inline-grid size-7 pointer-coarse:size-11 place-items-center rounded-sm text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring";

async function call(method: "PATCH" | "DELETE", body: Record<string, unknown>): Promise<{ ok: true; conversation?: Item } | { ok: false; message: string }> {
  const res = await fetch("/api/ask/conversations", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const json = (await res?.json().catch(() => null)) as { ok: boolean; conversation?: Item; message?: string } | null;
  if (json?.ok) return { ok: true, conversation: json.conversation };
  return { ok: false, message: json?.message ?? "That did not go through. Try again." };
}

/** The meta line under a title: its day, then the RFPs it touched, two by name. */
/** Where "Show older" picks up: the last row's time and id, as the list reads it (conversations.ts `olderThan`). */
const placeOf = (last: Pick<Item, "updated_at" | "conversation_id"> | undefined) => (last ? `${last.updated_at}|${last.conversation_id}` : null);

export function metaLine(c: Pick<Item, "updated_at" | "rfps">, zone: string): string {
  const names = c.rfps.length > 2 ? `${c.rfps.slice(0, 2).join(", ")} and ${c.rfps.length - 2} more` : c.rfps.join(", ");
  return [monthDay(c.updated_at, zone), names].filter(Boolean).join(" · ");
}

export function Conversations(props: ListProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { open, onOpenChange, ...list } = props;
  // The list mounts with each opening (the popup unmounts when closed), so it starts on This RFP, with no search.
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger aria-label="Your conversations" className={ICON_BUTTON}>
        <History aria-hidden className="size-4" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-2 p-2">
        <List {...list} onClose={() => onOpenChange(false)} />
      </PopoverContent>
    </Popover>
  );
}

/** The list as full size's left column, always there; "g c" puts focus in its search. */
export function ConversationsColumn({ version, ...list }: ListProps & { version: string }) {
  return (
    <nav aria-label="Your conversations" className="flex w-[264px] shrink-0 flex-col border-r border-border">
      <div className="flex h-11 shrink-0 items-center border-b border-border px-4">
        <h2 className="text-table font-semibold">Your conversations</h2>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
        <List {...list} column version={version} onClose={() => {}} />
      </div>
    </nav>
  );
}

interface ListProps {
  current: string | null;
  /** The RFP whose page this is, for This RFP; null elsewhere. */
  rfpId: string | null;
  zone: string;
  onPick: (conversation_id: string) => void;
  onChanged: (c: Item) => void;
  onDeleted: (conversation_id: string) => void;
}

function List({ current, rfpId, zone, onPick, onChanged, onDeleted, onClose, column = false, version }: ListProps & { onClose: () => void; column?: boolean; version?: string }) {
  const [chosen, setView] = useState<ConversationView>(rfpId ? "rfp" : "recent");
  // The column stays as the person moves: off an RFP's pages, This RFP has nothing to show and Recent stands in.
  const view: ConversationView = chosen === "rfp" && !rfpId ? "recent" : chosen;
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Item[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const field = useRef<HTMLInputElement>(null);

  const fetchRows = useCallback(
    async (before: string | null) => {
      const params = new URLSearchParams(q.trim() ? { q: q.trim() } : { view, ...(rfpId ? { rfp: rfpId } : {}), ...(before ? { before } : {}) });
      const res = await fetch(`/api/ask/conversations?${params}`).catch(() => null);
      const json = (await res?.json().catch(() => null)) as { ok?: boolean; conversations?: Item[]; more?: boolean } | null;
      if (!json?.ok || !json.conversations) return setError("Your conversations did not load. Close this and open it again.");
      setError(null);
      setRows((r) => (before ? [...(r ?? []), ...json.conversations!] : json.conversations!));
      setMore(!!json.more);
    },
    [q, view, rfpId],
  );

  useEffect(() => {
    // A search waits for a pause in the typing; a view loads at once.
    const t = setTimeout(() => void fetchRows(null), q.trim() ? 200 : 0);
    return () => clearTimeout(t);
    // `version` moves when the open conversation is named or answered, so the column reads its rows again.
  }, [fetchRows, q, version]);

  const replace = (c: Item) => {
    setRows((r) => (r ?? []).map((x) => (x.conversation_id === c.conversation_id ? c : x)).filter((x) => view !== "pinned" || q.trim() || x.pinned_at));
    onChanged(c);
  };

  // Down from the field reaches the first row; Up and Down step through the rows' open buttons.
  const step = (e: KeyboardEvent, from: HTMLElement | null) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("[data-open-row]") ?? [])];
    if (!buttons.length) return;
    e.preventDefault();
    const at = from ? buttons.indexOf(from as HTMLButtonElement) : -1;
    const next = e.key === "ArrowDown" ? at + 1 : at - 1;
    if (next < 0) field.current?.focus();
    else buttons[Math.min(next, buttons.length - 1)]?.focus();
  };

  const searching = !!q.trim();
  const options = [...(rfpId ? [{ value: "rfp" as const, label: "This RFP" }] : []), { value: "pinned" as const, label: "Pinned" }, { value: "recent" as const, label: "Recent" }];
  const empty = searching ? "No conversation of yours says that." : view === "rfp" ? "None about this RFP yet." : view === "pinned" ? PINNED_EMPTY : "None yet.";

  return (
    <>
      <Input ref={field} autoFocus={!column} data-conversations-search value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => step(e, null)} placeholder="Search your conversations" aria-label="Search your conversations" className="h-8" />
      {!searching && <Segmented label="Which conversations" options={options} value={view} onValueChange={setView} wide />}
      {error && <FormError>{error}</FormError>}
      <ul ref={list} aria-label="Your conversations" className={cn("-mx-1 overflow-y-auto", column ? "min-h-0 flex-1" : "max-h-80")}>
        {rows?.length === 0 && <li className="px-2 py-1.5 text-meta text-tertiary">{empty}</li>}
        {rows?.map((c) => (
          <Row key={c.conversation_id} c={c} zone={zone} current={c.conversation_id === current} onStep={step} onPick={() => (onPick(c.conversation_id), onClose())} onReplace={replace} onDeleted={() => (setRows((r) => (r ?? []).filter((x) => x.conversation_id !== c.conversation_id)), field.current?.focus(), onDeleted(c.conversation_id))} />
        ))}
      </ul>
      {more && !searching && (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => void fetchRows(placeOf(rows?.at(-1)))}>
          Show older
        </Button>
      )}
    </>
  );
}

function Row({ c, zone, current, onStep, onPick, onReplace, onDeleted }: { c: Item; zone: string; current: boolean; onStep: (e: KeyboardEvent, from: HTMLElement) => void; onPick: () => void; onReplace: (c: Item) => void; onDeleted: () => void }) {
  const [mode, setMode] = useState<"idle" | "rename" | "delete">("idle");
  const [name, setName] = useState(c.title ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const title = c.title ?? "A conversation";

  const act = async (method: "PATCH" | "DELETE", body: Record<string, unknown>, done: (r: { conversation?: Item }) => void | Promise<void>) => {
    if (pending) return;
    setPending(true);
    const r = await call(method, { id: c.conversation_id, ...body });
    setPending(false);
    if (!r.ok) return setError(r.message);
    setError(null);
    await done(r);
  };
  const leave = () => (setMode("idle"), setName(c.title ?? ""), setError(null));
  // Share shares it and copies the link; once shared, the same item is Copy link; the toast says so, or gives the link when the clipboard refuses.
  const share = () =>
    void act("PATCH", { shared: true }, async (r) => {
      if (r.conversation) onReplace(r.conversation);
      const link = shareLink(c.conversation_id, window.location.origin);
      const copied = await navigator.clipboard.writeText(link).then(
        () => true,
        () => false,
      );
      toast(copied ? SHARED_LINE : `Shared. Copy its link: ${link}`);
    });

  if (mode === "rename")
    return (
      <li className="px-1 py-1">
        <Input
          autoFocus
          value={name}
          aria-label={`New name for ${title}`}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void act("PATCH", { title: name }, (r) => (r.conversation && onReplace(r.conversation), setMode("idle")));
            } else if (e.key === "Escape") {
              // Esc keeps the old name and leaves the list open.
              e.preventDefault();
              e.stopPropagation();
              leave();
            }
          }}
          className="h-8"
        />
        <p className="mt-1 px-1 text-meta text-tertiary">Enter saves. Esc keeps the old name.</p>
        {error && <FormError className="mt-1 px-1">{error}</FormError>}
      </li>
    );

  if (mode === "delete")
    return (
      <li className="flex flex-col gap-2 rounded-sm bg-surface-hover px-2 py-2">
        <p className="text-table text-pretty">{DELETE_LINE}</p>
        <div className="flex gap-2">
          <Button size="sm" variant="destructive" onClick={() => void act("DELETE", {}, onDeleted)}>
            Delete
          </Button>
          <Button size="sm" variant="outline" autoFocus onClick={leave}>
            Keep
          </Button>
        </div>
        {error && <FormError>{error}</FormError>}
      </li>
    );

  return (
    <li className={cn("group flex flex-wrap items-center gap-x-1 rounded-sm pr-1 hover:bg-surface-hover", current && "bg-surface-selected")}>
      <button type="button" data-open-row onClick={onPick} onKeyDown={(e) => onStep(e, e.currentTarget)} aria-current={current || undefined} className="flex min-w-0 flex-1 flex-col items-start rounded-sm px-2 py-1.5 text-left outline-none focus-visible:focus-ring">
        <span className="flex w-full min-w-0 items-center gap-1.5">
          {c.pinned_at && (
            <>
              <Pin aria-hidden className="size-3 shrink-0 text-tertiary" />
              <span className="sr-only">Pinned</span>
            </>
          )}
          {c.shared_at && (
            <>
              <Users aria-hidden className="size-3 shrink-0 text-tertiary" />
              <span className="sr-only">Shared</span>
            </>
          )}
          <span className="min-w-0 truncate text-table">{title}</span>
        </span>
        {c.matched && <span className="w-full truncate text-meta text-muted-foreground">{c.matched}</span>}
        <span className="w-full truncate text-meta text-tertiary">{metaLine(c, zone)}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label={`More for ${title}`} className={cn(ICON_BUTTON, "shrink-0")}>
          <Ellipsis aria-hidden className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem onClick={() => setMode("rename")}>Rename</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void act("PATCH", { pinned: !c.pinned_at }, (r) => r.conversation && onReplace(r.conversation))}>{c.pinned_at ? "Unpin" : "Pin"}</DropdownMenuItem>
          <DropdownMenuItem onClick={share}>{c.shared_at ? "Copy link" : "Share"}</DropdownMenuItem>
          {c.shared_at && <DropdownMenuItem onClick={() => void act("PATCH", { shared: false }, (r) => r.conversation && onReplace(r.conversation))}>Stop sharing</DropdownMenuItem>}
          {c.held ? <p className="px-1.5 py-1 text-meta text-pretty text-muted-foreground">{HELD_LINE[c.held]}</p> : <DropdownMenuItem variant="destructive" onClick={() => setMode("delete")}>Delete</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      {error && <FormError className="w-full px-2 pb-1.5">{error}</FormError>}
    </li>
  );
}
