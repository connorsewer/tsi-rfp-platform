import Image from "next/image";

/**
 * D-089. The quiet frame around sign-in and invite pages: the TSI logo the rail uses, one heading,
 * one form. Design audit B17: the app's one decorative moment, kept quiet: a faint band of the
 * brand blue behind the card, nothing that moves.
 */
export function SignInFrame({ title, lede, children, footer }: { title: string; lede?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-background px-4 py-10">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-linear-to-b from-surface-selected to-transparent" />
      <div className="relative flex w-full max-w-sm flex-col gap-6 rounded-lg bg-surface p-6 shadow-raised ring-1 ring-border">
        <p className="flex items-center gap-2 text-body">
          <Image src="/brand/tsi-primary-black.png" alt="TSI" width={44} height={18} priority className="h-[18px] w-11 object-contain dark:hidden" />
          <Image src="/brand/TSI_Primary_White.png" alt="TSI" width={44} height={18} priority className="hidden h-[18px] w-11 object-contain dark:block" />
          <span className="border-l border-border-strong pl-2 text-meta text-muted-foreground">RFX workspace</span>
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
