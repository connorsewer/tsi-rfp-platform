"use client";

import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";

/**
 * Design audit B17 (A-S3): a detail page the shell state doesn't know (an intake item) names
 * itself in the breadcrumb. The page renders `<CrumbName name=… />`; the name is kept for that
 * one path, so it never shows on the page you go to next.
 */
let current: { path: string; name: string } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useCrumbName(path: string): string | null {
  const named = useSyncExternalStore(subscribe, () => current, () => null);
  return named?.path === path ? named.name : null;
}

export function CrumbName({ name }: { name: string }) {
  const path = usePathname();
  useEffect(() => {
    current = { path, name };
    emit();
    return () => {
      if (current?.path === path) current = null;
      emit();
    };
  }, [path, name]);
  return null;
}
