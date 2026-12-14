import type { Metadata } from "next";
import { myRfpViewChoice } from "@/lib/shell/viewer-rfp-view";
import { whatsNewFor } from "@/lib/tour/whats-new";
import { Geist_Mono, Literata } from "next/font/google";
import localFont from "next/font/local";
import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import { Suspense } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { clampEvidenceWidth, PREF_COOKIES, screenOf, type Density } from "@/components/shell/prefs";
import { THEME_SCRIPT } from "@/components/shell/theme";
import { TopBar } from "@/components/shell/top-bar";
import { ViewAsBanner } from "@/components/shell/view-as";
import { UpdateNotice } from "@/components/shell/update-notice";
import { currentBuild } from "@/lib/shell/build-id";
import { Toaster } from "@/components/ui/sonner";
import { AdminPrompt } from "@/components/shell/admin-prompt";
import { KeymapProvider } from "@/components/shell/keymap";
import { UndoProvider } from "@/components/shell/undo";
import { LeaveConfirmHost } from "@/components/tsi/unsaved-guard";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getDb } from "@/lib/domain/db";
import { SLOW_READ_MS, timed } from "@/lib/log/timed";
import { PolicyProvider } from "@/components/policy/policy-provider";
import { EmailProvider } from "@/components/shell/email-provider";
import { TeamFeaturesProvider } from "@/components/shell/team-features-provider";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { emailOn } from "@/lib/email/setting";
import { SignedInProvider } from "@/components/shell/signed-in";
import { AddressProvider } from "@/components/shell/address";
import { clientPolicy } from "@/lib/policy/client-values";
import { ROLE_LABEL } from "@/lib/auth/accounts";
import { signInOn } from "@/lib/shell/actor";
import { me, myViewer, READ_ONLY, shownMe } from "@/lib/shell/me";
import { ReadOnlyNotice } from "@/components/shell/read-only-notice";
import { isReviewPath, isSignInPath } from "@/lib/shell/site-gate";
import { signOutAction } from "./sign-in/actions";
import { shellState } from "@/lib/shell/state";
import { NONCE_HEADER } from "@/lib/shell/csp";
import { isStagingCopy } from "@/lib/shell/site-env";
import { ZoneProvider } from "@/components/shell/zone";
import { viewerZone } from "@/lib/shell/viewer-zone";
import { teamZone } from "@/lib/time/zone";
import { askBlocksOn, askOn } from "@/lib/ask/flag";
import { InsightsAddProvider } from "@/components/insights/add-provider";
import "./globals.css";
import { SkipLink } from "@/components/shell/skip-link";

/** Geist from Vercel's own build: Google's has no stylistic sets, and ss05 gives the capital I its bars, so "Il", "I-9" and "Section II" read apart (D-292). */
const geist = localFont({ src: "../../node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2", variable: "--font-sans", weight: "100 900", display: "swap" });
const geistMono = Geist_Mono({ variable: "--font-mono", subsets: ["latin"], display: "swap" });
/** The reading face (DESIGN.md Typography): the words the buyer will read. Optical size follows the text size. */
const literata = Literata({ variable: "--font-literata", subsets: ["latin"], display: "swap", axes: ["opsz"] });

/** Sets data-theme on <html> before first paint (DESIGN.md Themes), so no wrong-theme flash. It carries the page's nonce (D-110). */
const themeHead = (nonce: string | undefined) => (
  <head>
    <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
  </head>
);

export const metadata: Metadata = {
  title: "Signet",
  description: "Intake to submission for TSI RFP responses.",
  // favicon.ico comes from src/app; these sit under /brand so the sign-in proxy lets them through for people not yet signed in (proxy.ts matcher).
  icons: { icon: [{ url: "/brand/signet-icon.svg", type: "image/svg+xml" }], apple: "/brand/apple-touch-icon.png" },
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const jar = await cookies();
  const density: Density = jar.get(PREF_COOKIES.density)?.value === "compact" ? "compact" : "comfortable";
  const collapsed = jar.get(PREF_COOKIES.rail)?.value === "collapsed";
  const evidenceWidth = clampEvidenceWidth(jar.get(PREF_COOKIES.evidenceWidth)?.value ?? 400);
  const screenCookie = jar.get(PREF_COOKIES.screen)?.value;
  const screen = screenCookie === undefined ? undefined : screenOf(screenCookie);
  // A review link is for an outside reviewer: no workspace counts, names, jobs or shell reach its page (D-046).
  const head = await headers();
  // A missing record renders under /_missing (proxy.ts); the shell reads the address that was asked for, as the browser does.
  const path = head.get("x-asked-path") ?? head.get("x-pathname") ?? "/";
  const theme = themeHead(head.get(NONCE_HEADER) ?? undefined);
  const review = isReviewPath(path);
  // Sign-in pages stand alone too: nobody is signed in yet (D-089).
  if (review || isSignInPath(path)) {
    getDb(); // the team's zone is read when the database opens (D-164)
    return (
      <html lang="en" data-edge-canvas="" className={`${geist.variable} ${geistMono.variable} ${literata.variable} antialiased`} suppressHydrationWarning>
        {theme}
        <body className="min-h-full bg-background">
          <UpdateNotice build={currentBuild()} />
          <KeymapProvider>
            {/* An outside reviewer sees the team's times (D-164). */}
            <ZoneProvider zone={teamZone()} team={teamZone()}>
              <main id="main">{children}</main>
            </ZoneProvider>
          </KeymapProvider>
          <Toaster />
        </body>
      </html>
    );
  }
  const real = await me();
  const who = await shownMe();
  // A super admin looking as a writer (view-as.ts): the shell says so, and the way back is one press.
  const viewAs = real.role === "super_admin" && who.role === "writer";
  // The rail's Today count comes from its once-a-minute memo, so a page that shows no acts doesn't work them all out.
  const viewer = await myViewer();
  const rfpView = await myRfpViewChoice();
  const shell = timed("shell", "state read", () => shellState(getDb(), path, viewer, undefined, who, null, rfpView, after), () => ({ path }), SLOW_READ_MS);
  const name = who.name;
  // The person menu (help, the tour, the welcome) shows with sign-in off too, without a role or Sign out.
  const account = { role: signInOn() ? ROLE_LABEL[who.role] : null, signOut: signInOn() ? signOutAction : null, superAdmin: who.role === "super_admin", latestNew: whatsNewFor(who.role)[0]?.date ?? "", canViewAsWriter: signInOn() && real.role === "super_admin", viewAs };

  return (
    <html lang="en" data-density={density} className={`${geist.variable} ${geistMono.variable} ${literata.variable} h-full antialiased`} suppressHydrationWarning>
      {theme}
      <body className="h-full overflow-hidden bg-surface lg:bg-background" data-role={signInOn() ? who.role : undefined}>
        <SkipLink />
        <KeymapProvider>
          <ZoneProvider zone={await viewerZone()} team={teamZone()}>
          <UndoProvider>
            <NuqsAdapter>
              <PolicyProvider values={clientPolicy()}>
                <EmailProvider on={emailOn(getDb())}>
                  <TeamFeaturesProvider on={teamFeaturesOn()}>
                  <InsightsAddProvider on={signInOn() && askBlocksOn()}>
                  <SignedInProvider name={name}>
                    <AddressProvider path={path}>
                    <TooltipProvider>
                      <Suspense>
                        <AppShell
                          rail={{ actorName: name, account }}
                          initialState={shell}
                          initialCollapsed={collapsed}
                          initialDensity={density}
                          initialEvidenceWidth={evidenceWidth}
                          initialScreen={screen}
                          ask={askOn()}
                          banner={
                            <>
                              {viewAs && <ViewAsBanner />}
                              <UpdateNotice build={currentBuild()} />
                            </>
                          }
                          topBar={<TopBar staging={isStagingCopy()} />}
                        >
                          {children}
                        </AppShell>
                      </Suspense>
                    </TooltipProvider>
                    </AddressProvider>
                  </SignedInProvider>
                  </InsightsAddProvider>
                  </TeamFeaturesProvider>
                </EmailProvider>
              </PolicyProvider>
            </NuqsAdapter>
          </UndoProvider>
          </ZoneProvider>
        </KeymapProvider>
        <AdminPrompt />
        <LeaveConfirmHost />
        {signInOn() && who.role === "viewer" && <ReadOnlyNotice message={READ_ONLY} />}
        <Toaster />
      </body>
    </html>
  );
}
