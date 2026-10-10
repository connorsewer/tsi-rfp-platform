"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { awayLine, dotted } from "@/lib/shell/away-words";
import { useShellState } from "./shell-state";

/**
 * R10, away and back. While Ask isn't in front (closed, or open behind Evidence):
 *
 * - a turn of the person's running shows as the Ask button's working dot, and the browser tab's
 *   title starts with "• " whether or not Ask is in front;
 * - a turn this tab saw running that ends says so once: one toast through the app's Toaster
 *   ("Finished: <title>", with Open, a press), and the blue dot on the button until that
 *   conversation opens. A stop says nothing: Stop is pressed only in the panel. A turn that ended
 *   while Ask was in front says nothing new either: the panel's own live region said it.
 *
 * Each tab says it once; two tabs open say it once each.
 */
export function useAskAway({ inFront, conversation, open }: { inFront: boolean; conversation: string | null; open: (conversation_id: string) => void }): {
  working: boolean;
  finished: string | null;
} {
  const { askRunning, askEnded } = useShellState();
  const running = !!askRunning;
  const [finished, setFinished] = useState<string | null>(null);
  const seen = useRef(new Set<string>());
  const said = useRef(new Set<string>());
  const front = useRef(inFront);
  const opener = useRef(open);
  useEffect(() => {
    front.current = inFront;
    opener.current = open;
  });

  const runningTurn = askRunning?.turn_id;
  useEffect(() => {
    if (runningTurn) seen.current.add(runningTurn);
  }, [runningTurn]);

  useEffect(() => {
    if (!askEnded || said.current.has(askEnded.turn_id) || !seen.current.has(askEnded.turn_id)) return;
    said.current.add(askEnded.turn_id);
    const line = awayLine(askEnded);
    if (front.current || !line) return;
    const id = askEnded.conversation_id;
    setFinished(id);
    toast(line, { id: askEnded.turn_id, action: { label: "Open", onClick: () => opener.current(id) } });
  }, [askEnded]);

  // The blue dot is that conversation's: it goes when that conversation is in front, not when any Ask opens.
  if (finished && inFront && conversation === finished) setFinished(null);

  // The tab title's dot. Next writes the title on each navigation, so a watcher puts the dot back, or takes it off once the turn ends.
  const live = useRef(running);
  useEffect(() => {
    live.current = running;
    document.title = dotted(document.title, running);
  }, [running]);
  useEffect(() => {
    const fix = () => {
      const want = dotted(document.title, live.current);
      // Only when it differs, so the watcher's own write never sets it off again.
      if (want !== document.title) document.title = want;
    };
    const watch = new MutationObserver(fix);
    watch.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => {
      watch.disconnect();
      document.title = dotted(document.title, false);
    };
  }, []);

  return { working: running && !inFront, finished };
}
