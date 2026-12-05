/**
 * RFC 5322 display-name handling for a `From` header. A display name that
 * carries `<`, `>`, `"`, `,`, `;`, `@` or line breaks could otherwise add
 * recipients, break out of the mailbox, or inject headers.
 */

// Characters a person's name must never contain on the way in.
const FORBIDDEN_IN_DISPLAY_NAME = /[<>"@\u0000-\u001f\u007f]/;

/** True when `value` is safe to store as a sender display name. */
export function isSafeSenderDisplayName(value: string): boolean {
  return !FORBIDDEN_IN_DISPLAY_NAME.test(value);
}

// RFC 5322 "specials" plus whitespace-free atoms: anything else must be quoted.
const NEEDS_QUOTING = /[()<>[\]:;@\\,."]/;

/**
 * Build `Name <address>` safely: control characters (CR/LF included) are
 * dropped, and names with specials are emitted as an escaped quoted-string.
 * A name that ends up empty yields just the bare address.
 */
export function formatMailbox(displayName: string | null | undefined, address: string): string {
  const cleanAddress = address.replace(/[\u0000-\u001f\u007f<>\s]/g, "");
  const name = (displayName ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!name) return cleanAddress;
  const rendered = NEEDS_QUOTING.test(name)
    ? `"${name.replace(/[\\"]/g, "\\$&")}"`
    : name;
  return `${rendered} <${cleanAddress}>`;
}
