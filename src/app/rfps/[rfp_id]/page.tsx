import { notFound, redirect } from "next/navigation";
import { nextStagePath } from "@/components/rfp/stages";
import { getDb } from "@/lib/domain/db";
import { rfpFrame } from "@/lib/rfp/frame";

/** WO-UI-04: lands on the stage that holds the next act. */
export default async function RfpIndex({ params }: PageProps<"/rfps/[rfp_id]">) {
  const { rfp_id } = await params;
  const frame = rfpFrame(getDb(), rfp_id);
  if (!frame) notFound();
  redirect(`/rfps/${rfp_id}/${nextStagePath(frame.facts)}`);
}
