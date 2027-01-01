import { z } from "zod";

/**
 * Payload schemas accept what was accepted before them: rows queued by an older
 * release must still be delivered, so a required field only has to be present
 * and everything else passes through untouched.
 */
export function required<T = string>(message: string) {
  return z.custom<T>((value) => Boolean(value), { error: message });
}

export function optional<T = string>() {
  return z.custom<T>().optional();
}
