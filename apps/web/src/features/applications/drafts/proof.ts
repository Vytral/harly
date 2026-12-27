import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * What a browser holds about a server draft. A handle lets the device that saved
 * a copy save over it; it reads nothing. An open ticket lets the device that
 * spent an emailed link load the draft, once.
 */
function secret(): string {
  const value = process.env.BETTER_AUTH_SECRET ?? process.env.AI_ENCRYPTION_KEY;
  if (value) return value;
  if (process.env.NODE_ENV === "production") throw new Error("BETTER_AUTH_SECRET is required.");
  return "harly-dev-only";
}

const mac = (...parts: string[]) =>
  createHmac("sha256", secret()).update(JSON.stringify(["application-draft", ...parts])).digest("base64url");

const equal = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const signDraftHandle = (draftId: string, jobId: string, email: string) =>
  `${draftId}.${mac("handle", draftId, jobId, email.trim().toLowerCase())}`;

/** The draft this handle may overwrite, for this job and address. */
export function readDraftHandle(handle: unknown, jobId: string, email: string): string | null {
  if (typeof handle !== "string") return null;
  const [draftId = "", signature = ""] = handle.split(".");
  return draftId && equal(signature, mac("handle", draftId, jobId, email.trim().toLowerCase()))
    ? draftId
    : null;
}

export const DRAFT_COOKIE = "harly_draft";
export const DRAFT_COOKIE_SECONDS = 15 * 60;

export function signOpenTicket(draftId: string, jobId: string, now = Date.now()) {
  const expires = String(now + DRAFT_COOKIE_SECONDS * 1000);
  return `${draftId}.${expires}.${mac("open", draftId, jobId, expires)}`;
}

export function readOpenTicket(ticket: string | undefined, jobId: string, now = Date.now()): string | null {
  const [draftId = "", expires = "", signature = ""] = (ticket ?? "").split(".");
  if (!draftId || Number(expires) <= now) return null;
  return equal(signature, mac("open", draftId, jobId, expires)) ? draftId : null;
}
