import { redirect } from "next/navigation";

export default async function RfpIndex({ params }: PageProps<"/rfps/[rfp_id]">) {
  const { rfp_id } = await params;
  redirect(`/rfps/${rfp_id}/package`);
}
