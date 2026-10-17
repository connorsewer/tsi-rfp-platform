"use client";

import { usePathname } from "next/navigation";
import { SubNav } from "@/components/tsi/sub-nav";

/**
 * Settings holds the workspace's configuration as views, so Policy left the
 * rail. Add a view here (one line) rather than a new rail item. Workspace comes first and System last
 * (D-112): what an admin changes about people, then how the app itself runs.
 */
export const SETTINGS_VIEWS = [
  { href: "/settings", label: "Workspace" },
  { href: "/policy", label: "Policy" },
  { href: "/settings/crm", label: "CRM" },
  { href: "/settings/agents", label: "Agents" },
  { href: "/settings/system", label: "System" },
];

export function SettingsNav() {
  const pathname = usePathname();
  return <SubNav label="Settings views" rule={false} items={SETTINGS_VIEWS.map((v) => ({ href: v.href, label: v.label, active: pathname === v.href || (v.href !== "/settings" && pathname.startsWith(`${v.href}/`)) }))} />;
}
