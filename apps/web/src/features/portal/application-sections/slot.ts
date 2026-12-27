import { defineServerSlot } from "@/lib/slots";

import type { PortalApplicationContext, PortalApplicationRegion } from "./types";

export function definePortalSection<Data = undefined>(
  slot: Parameters<typeof defineServerSlot<PortalApplicationRegion, PortalApplicationContext, Data>>[0],
) {
  return defineServerSlot(slot);
}
