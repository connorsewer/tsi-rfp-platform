/**
 * Audit SH-22. Ops detail (a model id, a server switch) folded under the plain-words line
 * it explains, so Settings reads for Nikki and still answers the person running the server.
 */
export function Advanced({ children }: { children: React.ReactNode }) {
  return (
    <details className="text-meta text-muted-foreground">
      <summary className="w-fit cursor-pointer rounded-xs outline-none focus-visible:focus-ring">Advanced</summary>
      <p className="mt-1 text-pretty">{children}</p>
    </details>
  );
}
