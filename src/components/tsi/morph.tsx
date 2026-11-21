"use client";

import { useState } from "react";

/**
 * A button label that changes with state ("Approve answer" to "Approve over 2 flags",
 * "Record outcome" to "Create the RFP") blurs in rather than jumping. The first label just shows.
 */
export function Morph({ children }: { children: string }) {
  const [shown, setShown] = useState(children);
  const [moved, setMoved] = useState(false);
  if (children !== shown) {
    setShown(children);
    setMoved(true);
  }
  return (
    <span key={children} className={moved ? "inline-block animate-morph" : undefined}>
      {children}
    </span>
  );
}
