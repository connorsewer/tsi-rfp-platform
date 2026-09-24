"use client";

import { Toaster as Sonner, type ToasterProps } from "sonner";

/** Bottom center, 4 s (shell.md Global Toaster; audit 2 SH-07: bottom right covered act bars and the tour card). Flat, bordered, tokens only. */
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      position="bottom-center"
      duration={4000}
      toastOptions={{
        classNames: {
          toast: "!rounded-md !border !border-border !bg-surface !text-foreground !shadow-overlay !text-table !font-sans",
          description: "!text-muted-foreground",
          actionButton: "!bg-primary !text-primary-foreground !rounded-sm",
        },
      }}
      {...props}
    />
  );
}
