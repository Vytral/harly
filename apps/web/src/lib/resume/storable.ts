/**
 * Text read from a file, without what Postgres refuses to store: a NUL, or half
 * of a surrogate pair. A file can carry either (`&#0;` in a .docx, `\u0000` in a
 * JSON resume), and cutting long text can make the second.
 */
const UNSTORABLE = /\u0000|\p{Surrogate}/gu;

export function storable<T>(value: T): T {
  if (typeof value === "string") return value.replace(UNSTORABLE, "") as T;
  if (Array.isArray(value)) return value.map(storable) as T;
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, storable(item)])) as T;
  }
  return value;
}
