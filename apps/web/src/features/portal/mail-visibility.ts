import { bareAddress } from "@/lib/mail/address";

/**
 * A candidate's threads can also hold mail that is not for them: a colleague
 * answering a forwarded message, or a team email sent elsewhere. Only what they
 * wrote, or what was sent to them, is theirs to read or download.
 */
export function isMailOfCandidate(
  row: { direction: string; messageId: string | null; fromEmail: string; toEmails: unknown },
  /** Theirs now and before an email change, lowercased. */
  addresses: ReadonlySet<string>,
): boolean {
  // Written in Harly by or to them: true whatever their address is now.
  if (row.messageId && /^<portal(-reply)?\./.test(row.messageId)) return true;
  const is = (address: unknown) =>
    typeof address === "string" && addresses.has(bareAddress(address).toLowerCase());
  if (Array.isArray(row.toEmails) && row.toEmails.some(is)) return true;
  // Imported mail is "inbound" unless the mailbox itself sent it, so a recruiter
  // writing to the candidate with the shared inbox in copy is covered above.
  return row.direction === "inbound" && is(row.fromEmail);
}
