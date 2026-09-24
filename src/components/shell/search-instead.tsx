"use client";

import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePalette } from "./palette-context";

/** Opens the command palette from a page (not-found, empty states). */
export function SearchInstead() {
  const { setOpen } = usePalette();
  return (
    <Button type="button" onClick={() => setOpen(true)}>
      <Search aria-hidden />
      Search
    </Button>
  );
}
