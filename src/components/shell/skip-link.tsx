"use client";

/**
 * M6 (D-197). "Skip to content" goes to the page's work: inside an RFP that is the stage's own region
 * (`#work`, under the header and the stage bar), so a keyboard skips the frame's thirty tab stops;
 * everywhere else it is `<main>`. Without script it is a plain link to `#main`.
 */
export function SkipLink() {
  return (
    <a
      href="#main"
      onClick={(e) => {
        const work = document.getElementById("work");
        if (!work) return;
        e.preventDefault();
        work.focus();
      }}
      className="sr-only outline-none focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-50 focus:rounded-sm focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground focus-visible:focus-ring"
    >
      Skip to content
    </a>
  );
}
