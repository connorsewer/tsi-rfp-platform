"use client";

import { usePathname } from "next/navigation";
import { Suspense } from "react";
import { LibraryTabs } from "@/components/library/library-tabs";
import { InsightsTabs } from "@/components/insights/insights-tabs";
import { SettingsNav } from "./settings-nav";

/**
 * Audit 6 P3: a section's views sit in one place, a row of tabs right under the top bar, for the
 * Library, Insights and Settings alike. They used to sit in the top bar (Library, Insights, where
 * they clipped on a phone) or under the page title (Settings). An RFP's views stay under its stages.
 */
export function SectionTabs() {
  const pathname = usePathname();
  const settings = /^\/(settings|policy)(\/|$)/.test(pathname);
  const tabs = settings ? <SettingsNav /> : <Suspense><LibraryTabs /><InsightsTabs /></Suspense>;
  if (!settings && !LIBRARY_PATHS.has(pathname) && pathname !== "/insights") return null;
  return <div className="shrink-0 border-b border-border bg-surface px-(--page-gutter)">{tabs}</div>;
}

const LIBRARY_PATHS = new Set(["/content", "/content/review", "/content/inbox", "/content/facts", "/content/owners"]);
