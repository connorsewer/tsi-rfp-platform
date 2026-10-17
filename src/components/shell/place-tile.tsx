"use client";

import { IconTile } from "@/components/tsi/icon-tile";
import { PLACE_HUE } from "@/lib/design/identity";
import { placeFor } from "@/lib/shell/nav";
import { useAddress } from "./address";
import { PLACE_ICONS } from "./nav";

/** D-206 (DESIGN.md rule 1): a page title is led by its place's icon tile; inside an RFP there is none. */
export function PlaceTile() {
  const place = placeFor(useAddress());
  return place ? <IconTile icon={PLACE_ICONS[place]} neutral hue={PLACE_HUE[place]} size="md" /> : null;
}
