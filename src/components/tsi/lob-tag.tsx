import { IdentityTag } from "@/components/tsi/identity-tag";
import { entityHue } from "@/lib/design/identity";

/**
 * X-15: a line of business always draws as an identity tag, so one fact never reads as a tag on one
 * page and plain text on the next. One line takes the hue the RFP header gives it; Company-wide, several
 * lines, or none take the neutral slate tag with the caller's words.
 */
export function LobTag({ values, text, className }: { values: readonly string[]; text: string; className?: string }) {
  const one = values.length === 1 && values[0] !== "OTHER" ? values[0]! : null;
  return (
    <IdentityTag hue={one ? entityHue(one) : "slate"} className={className}>
      {text}
    </IdentityTag>
  );
}
