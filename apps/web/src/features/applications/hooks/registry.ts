import { candidateActivityHook } from "./candidate-activity";
import { documentRequestsHook } from "./document-requests";
import { followUpHook } from "./follow-ups";
import type { ApplicationHook } from "./types";

/**
 * Every feature that reacts to an application being created or transitioned
 * adds its own file in this folder and one line here. Hooks run one after
 * another in this order.
 */
export const applicationHooks: readonly ApplicationHook[] = [candidateActivityHook, followUpHook, documentRequestsHook];
