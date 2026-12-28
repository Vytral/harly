/** What the sign-in code step accepts, and what a refusal means for the member. */
export type SecondStepMethod = "totp" | "backup";

/** Keeps what was typed or pasted to the shape of the code asked for. */
export function cleanCode(method: SecondStepMethod, value: string): string {
  if (method === "totp") return value.replace(/\D/g, "").slice(0, 6);
  // Backup codes are case sensitive and written as two groups of five.
  const compact = value.replace(/[^a-zA-Z0-9]/g, "").slice(0, 10);
  return compact.length > 5 ? `${compact.slice(0, 5)}-${compact.slice(5)}` : compact;
}

export function isCompleteCode(method: SecondStepMethod, code: string): boolean {
  return code.length === (method === "totp" ? 6 : 11);
}

export type SecondStepRefusal =
  /** Wrong or expired code: the member may try another. */
  | "rejected"
  /** This sign-in attempt is over: the password is needed again. */
  | "startAgain"
  | "throttled"
  | "failed";

export function secondStepRefusal(error: { code?: string; status?: number }): SecondStepRefusal {
  if (error.code === "INVALID_CODE" || error.code === "INVALID_BACKUP_CODE") return "rejected";
  if (error.code === "INVALID_TWO_FACTOR_COOKIE" || error.code === "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE") {
    return "startAgain";
  }
  return error.status === 429 ? "throttled" : "failed";
}
