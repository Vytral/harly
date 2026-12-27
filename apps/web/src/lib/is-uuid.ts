const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An address can carry anything; the database rejects a non-UUID with an error, not with no rows. */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}
