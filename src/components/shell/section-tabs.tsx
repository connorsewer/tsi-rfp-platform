"use client";

import { useAddress } from "@/components/shell/address";
import { Suspense } from "react";
import { LibraryTabs, isEntryPath } from "@/components/library/library-tabs";
import { InsightsTabs } from "@/components/insights/insights-tabs";
import { SettingsNav } from "./settings-nav";

/**
 * A page under a place keeps its tab row (the search is under Entries); the place name is the top-bar crumb.
 * A section's views sit in one place, a row of tabs right under the top bar, for the
 * Library, Insights and Settings alike. An RFP's views stay under its stages.
 */
export function SectionTabs() {
  const pathname = useAddress();
  const settings = /^\/(settings|policy)(\/|$)/.test(pathname);
  const tabs = settings ? <SettingsNav /> : <Suspense><LibraryTabs /><InsightsTabs /></Suspense>;
  if (!settings && !LIBRARY_PATHS.has(pathname) && !isEntryPath(pathname) && pathname !== "/insights") return null;
  return <div className="shrink-0 border-b border-border bg-surface px-(--page-gutter)">{tabs}</div>;
}

const LIBRARY_PATHS = new Set(["/content", "/content/review", "/content/inbox", "/content/facts", "/content/owners", "/content/search"]);
