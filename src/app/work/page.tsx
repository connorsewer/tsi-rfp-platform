import { redirect } from "next/navigation";

/** The command center table moved: acts live on Today, the RFP list on /rfps (WO-UI-06). */
export default function WorkPage() {
  redirect("/today");
}
