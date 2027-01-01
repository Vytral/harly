import { followUpWakeHandler } from "@/features/tasks/follow-up-wake";

import { messageReceivedEvent } from "./event";
import type { InboundMessageHandler } from "./inbound";
import { portalMessageNotice } from "./notify-team";

/**
 * Every feature that reacts to mail or messages from a candidate adds its
 * handler here, one line each. Handlers run one after another in this order.
 */
export const inboundMessageHandlers: readonly InboundMessageHandler[] = [
  messageReceivedEvent,
  portalMessageNotice,
  followUpWakeHandler,
];
