/**
 * Step errors as they may leave the server. A stored error can be a raw message
 * ("params: ..." from a failed query, or a quoted AI answer), in old rows too.
 */
import { storableError } from "@/lib/sanitize-error";

const CODE = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;
const HIDDEN = "ACTION_FAILED";

/** For the activity views, which show codes only: anything else is not one. */
export function errorCode(value: string): string;
export function errorCode(value: string | null): string | null;
export function errorCode(value: string | null): string | null {
  return value === null || CODE.test(value) ? value : HIDDEN;
}

/** For the run views of the API and MCP, which carry the message. */
export function errorText(value: unknown): string {
  const text = String(value);
  // A long code would read as an opaque token and be redacted.
  return CODE.test(text) ? text : storableError(new Error(text), HIDDEN);
}
