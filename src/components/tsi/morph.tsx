"use client";

import { useState } from "react";

/**
 * Audit 6 P9. A button label that changes with state ("Check and approve" to "Approve answer",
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
