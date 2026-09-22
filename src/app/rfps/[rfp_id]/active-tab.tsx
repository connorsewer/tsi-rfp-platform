"use client";

import { usePathname } from "next/navigation";
import { WorkspaceTabs } from "@/components/rfp/workspace-header";

/** The tab strip needs the current segment; the layout is cached across tab changes. */
export function ActiveTab({ rfpId }: { rfpId: string }) {
  const pathname = usePathname();
  const active = pathname.split("/")[3] ?? "package";
  return <WorkspaceTabs rfpId={rfpId} active={active} />;
}
