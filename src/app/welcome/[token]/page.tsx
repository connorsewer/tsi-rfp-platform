import type { Metadata } from "next";
import { SetPasswordForm } from "@/components/auth/sign-in-forms";
import { SignInFrame } from "@/components/auth/sign-in-frame";
import { inviteFor, ROLE_HINT, ROLE_LABEL } from "@/lib/auth/accounts";
import { getDb } from "@/lib/domain/db";
import { TextLink } from "@/components/tsi/text-link";
import { acceptInviteAction } from "@/app/sign-in/actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { INVITE_DAYS } from "@/lib/auth/invite";

export const dynamic = "force-dynamic";
// The token is the credential: keep it out of search indexes and out of Referer headers.
export const metadata: Metadata = { title: "Welcome · Signet", robots: { index: false, follow: false }, referrer: "no-referrer" };

/** D-089. The one-time link a super admin sends: it names the person and lets them set a password. */
export default async function WelcomePage({ params }: PageProps<"/welcome/[token]">) {
  await showViewerTimes();
  const { token } = await params;
  // A link cut short when it was copied isn't an expired one, so it says which. Invite tokens are 32 random bytes, base64url.
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return (
      <SignInFrame title="This link is not complete" lede="Part of it was likely lost when it was copied. Open it again from the invite email.">
        <TextLink href="/sign-in">Go to sign in</TextLink>
      </SignInFrame>
    );
  }
  const who = inviteFor(getDb(), token);
  if (!who) {
    return (
      <SignInFrame title="This link has expired" lede={`It was already used, or it is more than ${INVITE_DAYS} days old. Ask a super admin to send a new one.`}>
        <TextLink href="/sign-in">Go to sign in</TextLink>
      </SignInFrame>
    );
  }
  const first = /\(([^)]+)\)/.exec(who.name)?.[1].trim() ?? who.name.split(" ")[0];
  return (
    <SignInFrame
      title={`Welcome, ${first}`}
      lede={
        <>
          You will sign in as <span className="text-foreground">{who.email}</span>. {ROLE_LABEL[who.role]}: {ROLE_HINT[who.role]}.
        </>
      }
      footer="This link works once. After this, sign in with your email and this password."
    >
      <SetPasswordForm act={acceptInviteAction} token={token} email={who.email} />
    </SignInFrame>
  );
}
