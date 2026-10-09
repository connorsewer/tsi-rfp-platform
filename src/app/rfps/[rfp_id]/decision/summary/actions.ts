"use server";

import { serverAction } from "@/lib/actions/server";

/** Freezes a new version of the go/no-go summary. Defined in `lib/go-no-go/actions.ts`. */
export const makeGoNoGoAct = serverAction("go_no_go_make", (rfp_id: string) => ({ rfp_id }));
