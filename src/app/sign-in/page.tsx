import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { FirstAdminForm, SignInForm } from "@/components/auth/sign-in-forms";
import { SignInFrame } from "@/components/auth/sign-in-frame";
import { safeNext, superAdminCount } from "@/lib/auth/accounts";
import { getDb } from "@/lib/domain/db";
import { signInOn } from "@/lib/shell/actor";
import { currentMe } from "@/lib/shell/me";
import { firstAdminAction, signInAction } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in · Signet", robots: { index: false, follow: false } };

/**
 * D-089. Sign in with a work email and password. Until anyone can sign in, the page sets up the
 * first super admin instead. With sign-in off there is nothing to do here.
 */
export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  await showViewerTimes();
  const next = (await searchParams).next;
  const to = typeof next === "string" ? next : null;
  if (!signInOn() || (await currentMe())) redirect(safeNext(to));

  if (superAdminCount(getDb()) === 0) {
    return (
      <SignInFrame
        title="Set up sign-in"
        lede="Everyone now signs in as themselves. Start with you: you will be the first super admin, then invite the team from Settings › Workspace."
        footer="This page shows only until the first super admin is set up."
      >
        <FirstAdminForm act={firstAdminAction} keyName={process.env.ADMIN_PASSWORD ? "Admin password" : "Site password"} />
      </SignInFrame>
    );
  }

  return (
    <SignInFrame title="Sign in" footer="No account yet, or forgot your password? Ask a super admin for a sign-in link.">
      <SignInForm act={signInAction} next={to} />
    </SignInFrame>
  );
}
