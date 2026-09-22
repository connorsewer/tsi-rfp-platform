"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/rfp/page-header";

export default function Error({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <Panel className="flex max-w-2xl flex-col items-start gap-3 px-6 py-10">
      <h1 className="text-xl font-semibold">This page did not load</h1>
      <p role="alert" className="text-pretty text-sm text-muted-foreground">
        {error.message || "Something went wrong on the server."} Try again. If it fails the same way, go back a step.
      </p>
      <Button type="button" onClick={() => retry()}>Try again</Button>
    </Panel>
  );
}
