"use client";

import { usePathname } from "next/navigation";
import { createContext, useContext } from "react";

const Asked = createContext<string | null>(null);

/** The address the first page load asked for (proxy.ts's x-asked-path on a missing record), read by the root layout. */
export function AddressProvider({ path, children }: { path: string; children: React.ReactNode }) {
  return <Asked.Provider value={path}>{children}</Asked.Provider>;
}

/**
 * The address in the bar. On a missing record (proxy.ts rewrites it to `/_missing`) the server renders
 * the not-found page under an internal path while the browser hydrates under the real one, so anything
 * drawn from the path differed and React threw #418 on the 404 page (audit A F15). No route of the app
 * starts with "/_", so such a path is read as the address that was asked for.
 */
export function useAddress(): string {
  const path = usePathname() ?? "/";
  const asked = useContext(Asked);
  return path.startsWith("/_") && asked ? asked : path;
}
