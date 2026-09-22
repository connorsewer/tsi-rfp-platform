import Link from "next/link";

/** Links a locator back to the package item it came from. */
export function Citation({
  rfpId,
  packageItemId,
  locator,
  children,
}: {
  rfpId: string;
  packageItemId: string;
  locator: string;
  children?: React.ReactNode;
}) {
  return (
    <Link
      href={`/rfps/${rfpId}/package#${packageItemId}:${locator}`}
      className="text-accent-strong underline decoration-accent-strong/40 underline-offset-2 hover:decoration-accent-strong"
    >
      {children ?? locator}
    </Link>
  );
}
