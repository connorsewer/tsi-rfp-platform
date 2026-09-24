"use client";

import { usePathname } from "next/navigation";
import { SubNav } from "@/components/tsi/sub-nav";

/**
 * Flow review FX-07: Settings holds the workspace's configuration as views, so Policy left the
 * rail. Add a view here (one line) rather than a new rail item.
 */
export const SETTINGS_VIEWS = [
  { href: "/settings", label: "Workspace" },
  { href: "/policy", label: "Policy" },
  { href: "/settings/agents", label: "Agents" },
  { href: "/settings/zoho", label: "Zoho" },
];

export function SettingsNav() {
  const pathname = usePathname();
  return <SubNav label="Settings views" items={SETTINGS_VIEWS.map((v) => ({ href: v.href, label: v.label, active: pathname === v.href }))} />;
}
