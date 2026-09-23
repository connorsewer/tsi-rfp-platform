"use client";

import { Toaster as Sonner, type ToasterProps } from "sonner";

/** Bottom right, 4 s (shell.md Global Toaster). Flat, bordered, tokens only. */
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      position="bottom-right"
      duration={4000}
      toastOptions={{
        classNames: {
          toast: "!rounded-md !border !border-border !bg-surface !text-foreground !shadow-overlay !text-[13px] !font-sans",
          description: "!text-muted-foreground",
          actionButton: "!bg-primary !text-primary-foreground !rounded-sm",
        },
      }}
      {...props}
    />
  );
}
