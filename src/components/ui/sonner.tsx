"use client";

import { Toaster as Sonner, type ToasterProps } from "sonner";

/** Bottom center, 4 s (shell.md Global Toaster: bottom right covered act bars and the tour card). Flat, bordered, tokens only. */
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      position="bottom-center"
      duration={4000}
      toastOptions={{
        classNames: {
          toast: "!rounded-md !border !border-border !bg-surface !text-foreground !shadow-overlay !text-table !font-sans",
          description: "!text-muted-foreground",
          // The chip stays small; on touch its press area is 44 px tall (Design, D-522).
          actionButton: "!relative !bg-primary !text-primary-foreground !rounded-sm pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2.5 pointer-coarse:after:content-['']",
        },
      }}
      {...props}
    />
  );
}
