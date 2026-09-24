import { PageSkeleton } from "@/components/shell/page-skeleton";

/** The RFP header and stage bar stay put; only the stage below waits. */
export default function StageLoading() {
  return <PageSkeleton rows={5} label="Loading this stage" />;
}
