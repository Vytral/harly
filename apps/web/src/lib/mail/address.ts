/** The address in `Name <address>`, or the text itself. */
export function bareAddress(from: string): string {
  const match = from.match(/<([^<>\s]+)>/);
  return (match ? match[1]! : from).trim();
}
