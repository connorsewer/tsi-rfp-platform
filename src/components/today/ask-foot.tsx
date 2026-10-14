"use client";

import { ArrowUp } from "lucide-react";
import { useRef, useState } from "react";
import { useAskLaunch } from "@/components/ask/ask-button";
import { openAsk } from "@/components/ask/open-ask";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Its accessible name and its placeholder, the same words. */
export const ASK_FOOT = "Ask about today's work";

/**
 * Today as home: one Ask field at the foot of Today's queue, the dock composer's shape on one line.
 * Enter or Send opens Ask in the dock on Today and sends the words as the person's turn, since the
 * press here is theirs; Send on an empty field puts them in it (D-199). It isn't drawn while Ask is
 * open, so the screen has one composer, or while Ask is off (hidden, never greyed). No key hint and
 * no ghost: those are the dock composer's. J and K are single keys, so they stand down while it has
 * focus; ⌘↵ stays the act form's (today-keys.tsx).
 */
export function AskFoot() {
  const launch = useAskLaunch();
  const [words, setWords] = useState("");
  const field = useRef<HTMLInputElement>(null);
  if (!launch || launch.open) return null;

  const send = () => {
    const prompt = words.trim();
    if (!prompt) return field.current?.focus();
    openAsk({ view: `${window.location.pathname}${window.location.search}`, prompt, send: true });
    setWords("");
  };

  return (
    <form
      data-ask-foot
      className="shrink-0 border-t border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <div className="relative">
        <Input ref={field} aria-label={ASK_FOOT} placeholder={ASK_FOOT} value={words} onChange={(e) => setWords(e.target.value)} maxLength={8_000} className="h-9 rounded-lg pr-11 text-body" />
        <Button type="submit" size="icon-sm" aria-label="Send" className="absolute top-1 right-1">
          <ArrowUp aria-hidden className="size-4" />
        </Button>
      </div>
    </form>
  );
}
