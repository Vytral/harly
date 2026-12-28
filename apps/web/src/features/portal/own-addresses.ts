import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import { db, invitation, mailboxes, user, workspaceSettings } from "@harly/db";

import { bareAddress } from "@/lib/mail/address";

/**
 * Mail providers anybody can have an address at: sharing one says nothing.
 * Missing one only matters to a workspace that sends from it, whose candidates
 * there would lose their own mail from the download.
 */
const PUBLIC_MAIL_BRANDS =
  /^(?:fastmail|gmx|googlemail|hotmail|hushmail|msn|outlook|protonmail|rediffmail|rocketmail|tutamail|tutanota|windowslive|yahoo|yandex|ymail|zohomail)\.(?:(?:co|com|net|org)\.)?[a-z]{2,4}$/;
const PUBLIC_MAIL_DOMAINS = new Set([
  "aol.com", "aol.co.uk", "aol.de", "aol.fr", "gmail.com", "harly.dev", "hey.com", "icloud.com", "mac.com", "me.com", "pm.me", "passport.com",
  // Exact, because the name alone could be a company's: `mail.io` is not `mail.com`.
  "bol.com.br", "email.com", "email.it", "inbox.com", "inbox.lv", "inbox.ru", "mail.com", "mail.ee", "mail.ru", "mailbox.org", "oi.com.br",
  "posteo.de", "posteo.net", "proton.me", "terra.cl", "terra.com", "terra.com.br", "terra.es", "tiscali.co.uk", "tiscali.it", "tuta.com",
  "tuta.io", "web.de", "zoho.com", "zoho.eu", "zoho.in",
  "live.at", "live.be", "live.ca", "live.cl", "live.co.uk", "live.com", "live.com.ar", "live.com.au", "live.com.mx", "live.com.pt",
  "live.de", "live.dk", "live.fi", "live.fr", "live.ie", "live.in", "live.it", "live.jp", "live.nl", "live.no", "live.se",
  "abv.bg", "centrum.cz", "freemail.hu", "rambler.ru", "ukr.net", "walla.co.il", "wanadoo.es",
  "126.com", "139.com", "163.com", "alice.it", "arcor.de", "att.net", "bellsouth.net", "bigpond.com", "bk.ru", "bluewin.ch",
  "btinternet.com", "caramail.com", "chello.nl", "comcast.net", "cox.net", "daum.net", "earthlink.net", "free.fr", "freenet.de",
  "globo.com", "globomail.com", "hanmail.net", "hetnet.nl", "home.nl", "ig.com.br", "interia.pl", "kabelmail.de", "kpnmail.nl", "kpnplanet.nl",
  "laposte.net", "libero.it", "list.ru", "movistar.es", "naver.com", "neuf.fr", "ntlworld.com", "numericable.fr", "o2.pl",
  "onet.pl", "optonline.net", "optusnet.com.au", "orange.es", "orange.fr", "planet.nl", "qq.com", "quicknet.nl", "r7.com", "sapo.pt",
  "sbcglobal.net", "seznam.cz", "sfr.fr", "shaw.ca", "sina.com", "skynet.be", "sky.com", "sohu.com", "sympatico.ca", "t-online.de",
  "talktalk.net", "telefonica.net", "telenet.be", "telia.com", "tin.it", "tutanota.de", "uol.com.br", "upcmail.nl", "verizon.net",
  "versatel.nl", "virgilio.it", "virgin.net", "virginmedia.com", "wanadoo.fr", "wp.pl", "xs4all.nl", "xtra.co.nz", "ya.ru", "ziggo.nl",
]);
const isPublicMail = (domain: string) => PUBLIC_MAIL_BRANDS.test(domain) || PUBLIC_MAIL_DOMAINS.has(domain);

/** The form domains are compared in: lower case, and punycode for other alphabets. */
function asciiDomain(domain: string): string {
  try {
    return new URL(`http://${domain}`).hostname;
  } catch {
    return domain;
  }
}

/** `Name <a+tag@B.com>` is the mailbox `a@b.com`. */
const mailbox = (address: string) => bareAddress(address).trim().toLowerCase().replace(/\+[^@]*(?=@)/, "");
const domainOf = (address: string) => asciiDomain(address.slice(address.lastIndexOf("@") + 1));
const within = (domain: string, parent: string) => domain === parent || domain.endsWith(`.${parent}`);

/**
 * Which of `addresses` belong to the team: a user (former members included),
 * somebody invited, an address the workspace sends or receives with, or any
 * address at the company's own domain, its subdomains and the ones it hangs from.
 */
export async function teamAddresses(workspaceId: string, addresses: readonly string[]) {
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
    [...sending.map(domainOf), ...(replyDomain ? [asciiDomain(replyDomain)] : [])].filter(
      (domain) => !isPublicMail(domain),
    ),
  );
  return (address: string) => {
    const value = mailbox(address);
    if (own.has(value)) return true;
    const domain = domainOf(value);
    // `mail.acme.com` sends for `acme.com`, and the other way round.
    return !isPublicMail(domain) && [...companyDomains].some((ours) => within(domain, ours) || within(ours, domain));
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
