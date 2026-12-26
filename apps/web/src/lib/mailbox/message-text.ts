/**
 * PostgreSQL text cannot hold NUL characters, and a malformed email can carry
 * them in any header or body. Returns the parsed message without them.
 */
export function withoutNulCharacters<T>(value: T): T {
  if (typeof value === "string") return value.replaceAll("\0", "") as T;
  if (Array.isArray(value)) return value.map(withoutNulCharacters) as T;
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, withoutNulCharacters(item)]),
    ) as T;
  }
  // Dates, buffers and other instances are kept as they are.
  return value;
}

/**
 * True when PostgreSQL refused the values themselves (SQLSTATE class 22, data
 * exception), so trying the same message again can never work.
 */
export function isUnstorableMessageError(error: unknown): boolean {
  for (let current = error, depth = 0; current && depth < 5; depth += 1) {
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === "string" && /^22[0-9A-Z]{3}$/.test(code)) return true;
    current = cause;
  }
  return false;
}
