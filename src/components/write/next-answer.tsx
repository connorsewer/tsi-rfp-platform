"use client";

import { createContext, useContext } from "react";

/** Where Approve and Skip move on to, on the Document only. Worked out in the browser: the server still lists an approval held for Undo (D-100). */
const NextAnswer = createContext<((requirement_id: string) => string | null) | null>(null);
export const NextAnswerProvider = NextAnswer.Provider;
export const useNextAnswer = () => useContext(NextAnswer);
