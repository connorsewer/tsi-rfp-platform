"use client";

import { createContext, useContext } from "react";
import { paperLook, type PaperFormat } from "@/lib/export/styles/paper-look";

/**
 * D-653: inside the "As in Word" paper, the document format it draws with (D-575); null elsewhere.
 * Answers and the editor read it to draw each TSI style as the Word file prints it.
 */
const Paper = createContext<PaperFormat | null>(null);

export const PaperProvider = Paper.Provider;
export const usePaper = () => useContext(Paper);

/** A styled paragraph or heading in an answer: on the paper in its TSI style's look, elsewhere as its classes say. */
export function PaperParagraph({ word, ...props }: React.ComponentProps<"p"> & { word: string }) {
  const paper = usePaper();
  return <p {...props} style={paper ? (paperLook(word, paper) ?? undefined) : undefined} />;
}
