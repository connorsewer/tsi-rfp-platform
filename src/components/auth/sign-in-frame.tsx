/** D-089. The quiet frame around sign-in and invite pages: the TSI mark, one heading, one form. */
export function SignInFrame({ title, lede, children, footer }: { title: string; lede?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <p className="flex items-center gap-2 text-body">
          <span className="font-semibold tracking-wide text-foreground">TSI</span>
          <span aria-hidden className="h-3.5 w-px bg-border-strong" />
          <span className="text-muted-foreground">RFX workspace</span>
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
