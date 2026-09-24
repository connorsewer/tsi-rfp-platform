import Link from "next/link";
import { Button } from "@/components/ui/button";
import { SearchInstead } from "@/components/shell/search-instead";

export const metadata = { title: "Not found · TSI RFX" };

/** Audit T-13. A link that points nowhere: say so, then offer search and Today. */
export default function NotFound() {
  return (
    <div className="flex max-w-[60ch] flex-col items-start gap-3 py-10">
      <h1 className="text-lg leading-6 font-semibold">There&rsquo;s nothing at this address</h1>
      <p className="text-[14px] text-pretty text-muted-foreground">The RFP, answer or page may have been removed, or the link was copied short. Search for it, or start from Today.</p>
      <div className="flex items-center gap-2">
        <SearchInstead />
        <Button variant="outline" render={<Link href="/today" />} nativeButton={false}>
          Go to Today
        </Button>
      </div>
    </div>
  );
}
