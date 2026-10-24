"use client";

import { Button } from "@/components/ui/button";
import { openFeedback } from "./send-feedback";

/** P-1: the Feedback page's empty act, opening the same box as the top bar's button. */
export function SendFeedbackButton() {
  return (
    <Button type="button" onClick={openFeedback}>
      Send feedback
    </Button>
  );
}
