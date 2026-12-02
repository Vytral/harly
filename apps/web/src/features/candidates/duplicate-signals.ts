/**
 * Pure rules for duplicate detection: accent-insensitive names, LIKE-pattern
 * escaping, email / phone / profile-link normalization and the matching rule
 * itself (`assessDuplicate`). No database or server imports so they can be unit
 * tested directly.
 *
 * Two candidates are possible duplicates only when they share an identity:
 * the same normalized email, phone or profile link (strong), or the same full
 * name, first AND last, in any order (weaker). A shared first name or a shared
 * last name alone never matches.
 */

/** Latin letters with diacritics -> base letters; mirrored in SQL by `translate`. */
export const ACCENT_FROM = "áàäâãåéèëêíìïîóòöôõúùüûñçýÿ";
export const ACCENT_TO = "aaaaaaeeeeiiiiooooouuuuncyy";

/** Lowercase, strip combining accents, collapse whitespace. "José  Núñez" -> "jose nunez". */
export function foldName(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Escape LIKE/ILIKE wildcards so a name like "100%" or "O_Brien" is matched
 * literally (Postgres' default escape character is backslash).
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** `%value%` pattern with wildcards in `value` escaped. */
export function containsPattern(value: string): string {
  return `%${escapeLikePattern(value)}%`;
}

/** Digits only; null when too short to be a usable identifier. */
export function normalizePhone(value: string | null | undefined): string | null {
  const digits = (value ?? "").replace(/\D/g, "").replace(/^00/, "");
  return digits.length >= 7 ? digits : null;
}

/** Trailing 8 digits, used to find candidate rows cheaply; `phonesMatch` decides. */
export function phoneKey(value: string | null | undefined): string | null {
  const digits = normalizePhone(value);
  return digits ? digits.slice(-8) : null;
}

/**
 * Same number written differently: "+54 11 5555-1234" equals "(011) 5555 1234".
 * One side may omit the country code, so the shorter number (without trunk
 * zeros) may be the tail of the longer one, but only when it is long enough to
 * identify a subscriber.
 */
export function phonesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const first = normalizePhone(a);
  const second = normalizePhone(b);
  if (!first || !second) return false;
  if (first === second) return true;
  const [short, long] = first.length <= second.length ? [first, second] : [second, first];
  const national = short.replace(/^0+/, "");
  return national.length >= 8 && long.endsWith(national);
}

const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

/**
 * Email identity: lowercase, "+tag" removed from the local part, and for Gmail
 * also dots removed and googlemail.com folded into gmail.com. Other providers
 * keep their dots because there they can name different mailboxes.
 */
export function normalizeEmail(value: string | null | undefined): string | null {
  const raw = (value ?? "").trim().toLowerCase();
  const at = raw.lastIndexOf("@");
  if (at < 1 || at === raw.length - 1) return null;
  let local = raw.slice(0, at);
  let domain = raw.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus > 0) local = local.slice(0, plus);
  if (GMAIL_DOMAINS.has(domain)) {
    local = local.replace(/\./g, "");
    domain = "gmail.com";
  }
  return local ? `${local}@${domain}` : null;
}

/** LinkedIn profile slug, lowercase and decoded: ".../in/Ana-Torres/?trk=x" -> "ana-torres". */
export function normalizeLinkedinUrl(value: string | null | undefined): string | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  const match = raw.match(/linkedin\.com\/(?:in|pub)\/([^/?#\s]+)/i);
  if (!match) return null;
  let slug = match[1]!;
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // keep the raw slug
  }
  slug = foldName(slug).replace(/\s/g, "");
  return slug.length >= 2 ? slug : null;
}

/** GitHub user name, lowercase: "https://github.com/Ana-Torres/repo" -> "ana-torres". */
export function normalizeGithubUrl(value: string | null | undefined): string | null {
  const match = (value ?? "").trim().match(/github\.com\/([^/?#\s]+)/i);
  if (!match) return null;
  const user = match[1]!.toLowerCase();
  return user.length >= 2 ? user : null;
}

/**
 * Words of a name, folded and sorted, so "Carlos Rivera", "RIVERA, Carlos" and
 * "Rivera Carlos" give the same key. Null unless both first and last name are
 * present: a lone first or last name never identifies anyone.
 */
export function nameTokens(firstName: string | null | undefined, lastName: string | null | undefined): string[] | null {
  const split = (value: string | null | undefined) =>
    foldName(value)
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);
  const first = split(firstName);
  const last = split(lastName);
  if (first.length === 0 || last.length === 0) return null;
  return [...first, ...last].sort();
}

export function fullNameKey(firstName: string | null | undefined, lastName: string | null | undefined): string | null {
  return nameTokens(firstName, lastName)?.join(" ") ?? null;
}

/** The city part of a location: "Buenos Aires, Argentina" -> "buenos aires". */
function cityKey(value: string | null | undefined): string | null {
  const city = foldName((value ?? "").split(",")[0]);
  return city.length >= 2 ? city : null;
}

function sameLocation(a: string | null | undefined, b: string | null | undefined): boolean {
  const cityA = cityKey(a);
  return Boolean(cityA) && cityA === cityKey(b);
}

function sameHeadline(a: string | null | undefined, b: string | null | undefined): boolean {
  const headline = foldName(a);
  return headline.length >= 3 && headline === foldName(b);
}

/** Why two candidates look like the same person. */
export type DuplicateReason =
  | "email"
  | "phone"
  | "linkedin"
  | "github"
  | "name"
  | "location"
  | "headline";

export type DuplicateIdentity = {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  location?: string | null;
  headline?: string | null;
  linkedinUrl?: string | null;
  githubUrl?: string | null;
};

export type DuplicateAssessment = {
  /** high: a shared email, phone or profile. medium: the same full name. */
  confidence: "high" | "medium";
  reasons: DuplicateReason[];
};

/**
 * The one rule behind every duplicate suggestion. A match needs a shared
 * identity (email, phone, LinkedIn or GitHub profile) or the same full name.
 * Location and headline only support a match, they never create one.
 */
export function assessDuplicate(a: DuplicateIdentity, b: DuplicateIdentity): DuplicateAssessment | null {
  const strong: DuplicateReason[] = [];
  const emailA = normalizeEmail(a.email);
  if (emailA && emailA === normalizeEmail(b.email)) strong.push("email");
  if (phonesMatch(a.phone, b.phone)) strong.push("phone");
  const linkedinA = normalizeLinkedinUrl(a.linkedinUrl);
  if (linkedinA && linkedinA === normalizeLinkedinUrl(b.linkedinUrl)) strong.push("linkedin");
  const githubA = normalizeGithubUrl(a.githubUrl);
  if (githubA && githubA === normalizeGithubUrl(b.githubUrl)) strong.push("github");

  const nameA = fullNameKey(a.firstName, a.lastName);
  const sameName = Boolean(nameA) && nameA === fullNameKey(b.firstName, b.lastName);
  if (strong.length === 0 && !sameName) return null;

  const reasons = [...strong];
  if (sameName) reasons.push("name");
  if (sameLocation(a.location, b.location)) reasons.push("location");
  if (sameHeadline(a.headline, b.headline)) reasons.push("headline");
  return { confidence: strong.length > 0 ? "high" : "medium", reasons };
}

/** Ordered pair used to store and look up a dismissal. */
export function orderedPair(first: string, second: string): [string, string] {
  const [a, b] = [first.toLowerCase(), second.toLowerCase()];
  return a < b ? [a, b] : [b, a];
}

/** English summary of the reasons, e.g. "Same name and same location". */
export function describeReasons(reasons: DuplicateReason[]): string {
  const labels: Record<DuplicateReason, string> = {
    email: "same email",
    phone: "same phone number",
    linkedin: "same LinkedIn profile",
    github: "same GitHub profile",
    name: "same name",
    location: "same location",
    headline: "same headline",
  };
  const phrase = reasons.map((reason) => labels[reason]);
  const joined =
    phrase.length > 1 ? `${phrase.slice(0, -1).join(", ")} and ${phrase.at(-1)}` : (phrase[0] ?? "");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}
