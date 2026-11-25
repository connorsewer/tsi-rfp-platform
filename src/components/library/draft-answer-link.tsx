import { MessageSquareText } from "lucide-react";
import Link from "@/components/ui/link";
import { buttonVariants } from "@/components/ui/button";

/** Library › Entries: the way in to drafting an answer from the library (L-11, D-251), beside Add and not a tab. */
export function DraftAnswerLink() {
  return (
    <Link href="/content/search" className={buttonVariants({ variant: "outline" })}>
      <MessageSquareText aria-hidden className="size-3.5" />
      Draft an answer
    </Link>
  );
}
