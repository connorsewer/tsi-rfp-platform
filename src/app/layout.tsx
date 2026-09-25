import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { cookies, headers } from "next/headers";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import { Suspense } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { clampEvidenceWidth, PREF_COOKIES, type Density } from "@/components/shell/prefs";
import { THEME_SCRIPT } from "@/components/shell/theme";
import { TopBar } from "@/components/shell/top-bar";
import { Toaster } from "@/components/ui/sonner";
import { AdminPrompt } from "@/components/shell/admin-prompt";
import { KeymapProvider } from "@/components/shell/keymap";
import { UndoProvider } from "@/components/shell/undo";
import { LeaveConfirmHost } from "@/components/tsi/unsaved-guard";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getDb } from "@/lib/domain/db";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { actorName } from "@/lib/shell/people";
import { isReviewPath } from "@/lib/shell/site-gate";
import { isStagingCopy } from "@/lib/shell/site-env";
import { requestActs, shellState } from "@/lib/shell/state";
import "./globals.css";

const geist = Geist({ variable: "--font-sans", subsets: ["latin"], display: "swap" });
const geistMono = Geist_Mono({ variable: "--font-mono", subsets: ["latin"], display: "swap" });

/** Sets data-theme on <html> before first paint (DESIGN.md Themes), so no wrong-theme flash. */
const themeHead = (
  <head>
    <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
  </head>
);

export const metadata: Metadata = {
  title: "TSI RFX",
  description: "Intake to submission for TSI RFP responses.",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const jar = await cookies();
  const density: Density = jar.get(PREF_COOKIES.density)?.value === "compact" ? "compact" : "comfortable";
  const collapsed = jar.get(PREF_COOKIES.rail)?.value === "collapsed";
  const evidenceWidth = clampEvidenceWidth(jar.get(PREF_COOKIES.evidenceWidth)?.value ?? 400);
  // A review link is for an outside reviewer: no workspace counts, names, jobs or shell reach its page (D-046, audit E-02).
  const path = (await headers()).get("x-pathname") ?? "/";
  const review = isReviewPath(path);
  if (review) {
    return (
      <html lang="en" className={`${geist.variable} ${geistMono.variable} antialiased`} suppressHydrationWarning>
        {themeHead}
        <body className="min-h-full bg-background">
          <KeymapProvider>
            <main id="main">{children}</main>
          </KeymapProvider>
          <Toaster />
        </body>
      </html>
    );
  }
  const shell = shellState(getDb(), path, DEMO_ACTOR_ID, requestActs(DEMO_ACTOR_ID));
  const name = actorName(DEMO_ACTOR_ID);

  return (
    <html lang="en" data-density={density} className={`${geist.variable} ${geistMono.variable} h-full antialiased`} suppressHydrationWarning>
      {themeHead}
      <body className="h-full overflow-hidden">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-50 focus:rounded-sm focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground"
        >
          Skip to content
        </a>
        <KeymapProvider>
          <UndoProvider>
            <NuqsAdapter>
              <TooltipProvider>
                <Suspense>
                  <AppShell
                    rail={{ actorName: name }}
                    initialState={shell}
                    initialCollapsed={collapsed}
                    initialDensity={density}
                    initialEvidenceWidth={evidenceWidth}
                    topBar={<TopBar staging={isStagingCopy()} />}
                  >
                    {children}
                  </AppShell>
                </Suspense>
              </TooltipProvider>
            </NuqsAdapter>
          </UndoProvider>
        </KeymapProvider>
        <AdminPrompt />
        <LeaveConfirmHost />
        <Toaster />
      </body>
    </html>
  );
}
