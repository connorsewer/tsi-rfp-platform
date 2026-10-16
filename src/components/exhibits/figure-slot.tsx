"use client";

import { ImageOff } from "lucide-react";
import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import type { FigureInfo } from "@/lib/exhibits/read";

/**
 * D-233: where a graphic stands in an answer's words. Any page that shows an answer draws its
 * graphics' lines here; only a page that hands down the RFP's graphics (`FiguresProvider`, with its
 * acts) draws the picture itself. Without it a graphic still reads as one, never as its line. Kept
 * apart from the acts so a page that only reads words takes none of them.
 */

export type FigureAnswer = { requirementId: string; text: string; canWrite: boolean };
export type FiguresValue = { rfpId: string; figures: Record<string, FigureInfo>; draw: ComponentType<{ rfpId: string; f: FigureInfo; answer: FigureAnswer | null }> };

export const Figures = createContext<FiguresValue | null>(null);
const Answer = createContext<FigureAnswer | null>(null);

/** Around one answer's words: its question and text, so each graphic in it can move or come out. */
export function AnswerFigures({ requirementId, text, canWrite, children }: FigureAnswer & { children: ReactNode }) {
  return <Answer.Provider value={{ requirementId, text, canWrite }}>{children}</Answer.Provider>;
}

/** The RFP's graphics the page handed down, for the pickers. */
export const useFigures = () => useContext(Figures);

/** "Graphic · Org chart.png · version 2 · also Exhibit 2". */
export function figureCaption(f: FigureInfo): string {
  return ["Graphic", f.name, `version ${f.n}`, ...(f.number !== null ? [`also Exhibit ${f.number}`] : [])].join(" · ");
}

export function AnswerFigure({ id }: { id: string }) {
  const page = useContext(Figures);
  const answer = useContext(Answer);
  const f = page?.figures[id];
  if (!page || !f || !f.on || !f.image)
    return (
      <p data-figure={id} className="flex items-center gap-2 rounded-sm border border-dashed border-border px-3 py-2 text-meta text-muted-foreground">
        <ImageOff aria-hidden className="size-3.5 shrink-0" />
        {!f ? "A graphic" : !f.on ? `A graphic no longer on this RFP: ${f.name}` : `Graphic · ${f.name}`}
      </p>
    );
  const Draw = page.draw;
  return <Draw rfpId={page.rfpId} f={f} answer={answer} />;
}
