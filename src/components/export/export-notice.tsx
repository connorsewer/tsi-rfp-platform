"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { toast } from "sonner";

/**
 * D-431. A download that could not be made comes back to Export with ?notice=…; the page shows its
 * words once and takes the notice off the address, so a reload does not show it again.
 */
export function ExportNotice({ text }: { text: string }) {
  const router = useRouter();
  const path = usePathname();
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current) return;
    shown.current = true;
    toast(text);
    router.replace(`${path}${window.location.hash}`, { scroll: false });
  }, [text, path, router]);
  return null;
}
