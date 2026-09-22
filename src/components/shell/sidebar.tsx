import Image from "next/image";
import Link from "next/link";
import { SidebarNav } from "./sidebar-nav";

/** Width is set; height computes. Never hardcode both on a brand asset. */
export function SidebarBrand() {
  return (
    <Link href="/work" className="block rounded-sm outline-offset-4 focus-visible:outline-2 focus-visible:outline-sidebar-ring">
      <Image src="/brand/TSI_Primary_White.png" alt="TSI" width={132} height={54} priority className="h-auto w-[132px]" />
      <span className="sr-only">TSI RFX platform, command center</span>
    </Link>
  );
}

export function Sidebar() {
  return (
    <div className="hidden w-60 shrink-0 flex-col gap-8 bg-sidebar px-4 py-6 lg:flex">
      <SidebarBrand />
      <SidebarNav />
      <p className="mt-auto text-xs text-sidebar-foreground/75">RFX platform · demo build</p>
    </div>
  );
}
