import { followUpWakeHandler } from "@/features/tasks/follow-up-wake";

import type { InboundMessageHandler } from "./inbound";

/**
 * Every feature that reacts to mail or messages from a candidate adds its
 * handler here, one line each. Handlers run one after another in this order.
 */
export const inboundMessageHandlers: readonly InboundMessageHandler[] = [followUpWakeHandler];
