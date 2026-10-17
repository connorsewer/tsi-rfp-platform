import { redirect } from "next/navigation";

/** Label reads and Label claim checks are one page with two cards (D-251); old links land on the reads card. */
export default function LabelReadsMoved(): never {
  redirect("/settings/system/labels#reads");
}
