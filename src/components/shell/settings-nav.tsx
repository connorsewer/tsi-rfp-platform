"use client";

import { usePathname } from "next/navigation";
import { SubNav } from "@/components/tsi/sub-nav";

/**
 * Flow review FX-07: Settings holds the workspace's configuration as views, so Policy left the
 * rail. Add a view here (one line) rather than a new rail item. Team comes first and System last
 * (audit C-05, D-112): what an admin changes about people, then how the app itself runs.
 */
export const SETTINGS_VIEWS = [
  { href: "/settings", label: "Team" },
  { href: "/policy", label: "Policy" },
  { href: "/settings/crm", label: "CRM" },
  { href: "/settings/agents", label: "Agents" },
  { href: "/settings/system", label: "System" },
];

export function SettingsNav() {
  const pathname = usePathname();
  return <SubNav label="Settings views" rule={false} items={SETTINGS_VIEWS.map((v) => ({ href: v.href, label: v.label, active: pathname === v.href || (v.href !== "/settings" && pathname.startsWith(`${v.href}/`)) }))} />;
}
