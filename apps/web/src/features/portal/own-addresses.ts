import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import { db, invitation, mailboxes, user, workspaceSettings } from "@harly/db";

import { bareAddress } from "@/lib/mail/address";

/** Mail providers anybody can have an address at: sharing one says nothing. */
const PUBLIC_MAIL_DOMAINS = new Set([
  "aol.com", "fastmail.com", "gmail.com", "gmx.com", "gmx.de", "googlemail.com", "harly.dev",
  "hey.com", "hotmail.com", "icloud.com", "live.com", "mail.com", "me.com", "msn.com",
  "orange.fr", "outlook.com", "proton.me", "protonmail.com", "web.de", "yahoo.com", "yandex.com", "zoho.com",
]);

/** `Name <a+tag@B.com>` is the mailbox `a@b.com`. */
const mailbox = (address: string) => bareAddress(address).trim().toLowerCase().replace(/\+[^@]*(?=@)/, "");
const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1);

/**
 * Which of `addresses` belong to the team: a user (former members included),
 * somebody invited, an address the workspace sends or receives with, or any
 * address at the company's own domain.
 */
async function teamAddresses(workspaceId: string, addresses: readonly string[]) {
  const asked = [...new Set(addresses.map(mailbox))];
  const untagged = (column: unknown) => sql<string>`regexp_replace(lower(${column}), '[+][^@]*@', '@')`;
  const [users, invited, [settings], boxes] = await Promise.all([
    db.select({ email: untagged(user.email) }).from(user).where(inArray(untagged(user.email), asked)),
    db
      .select({ email: untagged(invitation.email) })
      .from(invitation)
      .where(and(eq(invitation.organizationId, workspaceId), inArray(untagged(invitation.email), asked))),
    db.select().from(workspaceSettings).where(eq(workspaceSettings.organizationId, workspaceId)),
    db.select().from(mailboxes).where(eq(mailboxes.workspaceId, workspaceId)),
  ]);
  const present = (values: Array<string | null | undefined>) =>
    values.flatMap((value) => (value && value.includes("@") ? [mailbox(value)] : []));
  const sending = present([
    settings?.emailFrom,
    process.env.EMAIL_FROM,
    ...boxes.map((box) => box.address),
  ]);
  const own = new Set([
    ...users.map((row) => row.email),
    ...invited.map((row) => row.email),
    ...sending,
    ...present([
      settings?.emailSmtpUser,
      settings?.gcalAccountEmail,
      settings?.outlookAccountEmail,
      settings?.zoomAccountEmail,
      ...boxes.flatMap((box) => [box.imapUser, box.smtpUser]),
    ]),
  ]);
  const replyDomain = settings?.emailInboundReplyDomain?.trim().toLowerCase();
  const companyDomains = new Set(
    [...sending.map(domainOf), ...(replyDomain ? [replyDomain] : [])].filter(
      (domain) => !PUBLIC_MAIL_DOMAINS.has(domain),
    ),
  );
  return (address: string) => {
    const value = mailbox(address);
    return own.has(value) || companyDomains.has(domainOf(value));
  };
}

/**
 * The addresses whose mail a candidate may be shown, besides what was written
 * to or by them in Harly. Mail between teammates must never get out, so an
 * address that is the team's counts for nothing, the profile one included (an
 * internal applicant, or a typing mistake): mail with it cannot be told apart
 * from the team's own.
 */
export async function candidateMailAddresses(input: {
  workspaceId: string;
  profile: string;
  others: ReadonlyArray<string | null | undefined>;
}): Promise<{ addresses: string[]; mail: Set<string> }> {
  const profile = input.profile.trim().toLowerCase();
  const others = input.others.flatMap((address) => (address ? [address.trim().toLowerCase()] : []));
  const isTeams = await teamAddresses(input.workspaceId, [profile, ...others]);
  const mail = new Set([profile, ...others].filter((address) => !isTeams(address)));
  // The profile address still names their own records, such as drafts.
  return { addresses: [...new Set([profile, ...mail])], mail };
}
