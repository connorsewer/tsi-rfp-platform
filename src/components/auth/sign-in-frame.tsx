import { SignetMark } from "@/components/brand/signet-mark";
import { TsiWordmark } from "@/components/brand/tsi-logo";

/**
 * D-089. The quiet frame around sign-in and invite pages: the Signet mark the rail uses beside TSI's wordmark (D-227), one heading,
 * one form. The app's one decorative moment, kept quiet: a faint band of the
 * brand blue behind the card, nothing that moves.
 */
export function SignInFrame({ title, lede, children, footer }: { title: string; lede?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-background px-4 py-10">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-linear-to-b from-surface-selected to-transparent" />
      <div className="relative flex w-full max-w-sm flex-col gap-6 rounded-lg bg-surface p-6 shadow-raised ring-1 ring-border">
        <p className="flex items-center gap-2 text-body">
          <SignetMark className="size-5" />
          <span className="font-semibold tracking-[-0.03em]">Signet</span>
          <span className="flex items-center border-l border-border-strong pl-2.5"><TsiWordmark label="TSI" className="h-3.5" /></span>
        </p>
        <div className="flex flex-col gap-1.5">
          <h1 className="text-title font-semibold text-balance">{title}</h1>
          {lede && <p className="text-body text-muted-foreground text-pretty">{lede}</p>}
        </div>
        {children}
        {footer && <p className="border-t border-border pt-4 text-meta text-tertiary">{footer}</p>}
      </div>
    </div>
  );
}
