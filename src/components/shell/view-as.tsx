"use client";

import { Eye } from "lucide-react";
import { useRouter } from "next/navigation";
import { clearPref, PREF_COOKIES, setPref } from "./prefs";

type Router = Pick<ReturnType<typeof useRouter>, "refresh">;

/**
 * "See as writer" on or off. A view preference only: the server reads it for a real super admin and
 * every act still checks the real role (src/lib/shell/view-as.ts).
 */
export function viewAsWriter(on: boolean, router: Router) {
  if (on) setPref(PREF_COOKIES.viewAs, "writer");
  else clearPref(PREF_COOKIES.viewAs);
  router.refresh();
}

/** One line above the top bar while a super admin sees the app as a writer, with the way back. */
export function ViewAsBanner() {
  const router = useRouter();
  return (
    <div role="status" className="flex h-8 shrink-0 items-center justify-center gap-2 border-b border-border bg-surface-selected px-3 text-meta text-foreground">
      <Eye aria-hidden className="size-3.5" />
      <span>Seeing the app as a writer</span>
      <span aria-hidden>·</span>
      <button type="button" onClick={() => viewAsWriter(false, router)} className="rounded-xs underline underline-offset-2 hover:text-muted-foreground focus-visible:focus-ring">
        Back to your view
      </button>
    </div>
  );
}
