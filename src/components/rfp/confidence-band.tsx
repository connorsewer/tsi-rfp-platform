import { bandFor, type Band } from "@/lib/draft/confidence";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";

// One definition of the bands, in the draft module that routes on them.
export { bandFor, type Band };

/** WO-UI-03 shim: same props, renders the neutral meter. A bare number is never shown without its band. */
export function ConfidenceBand({ value, name = "Confidence" }: { value: number | null | undefined; name?: string }) {
  return <ConfidenceMeter value={value} name={name} />;
}
