import { safeFileName } from "./files";
import { removeWorkingLinks } from "./links";

export type Member = { userId: string; role: string; name: string; email: string };
/** Keys that hold a secret or the place a file is stored, wherever they appear. */
const PRIVATE_KEY = /(token|secret|password|passcode|cookie|storagekey|fileurl|resumeurl|resumekey|signingurl|avatarurl)/i;
/** Keys that hold a file's name. */
const NAME_KEY = /(filename|originalname)$/i;
/** A place in file storage, wherever it is quoted. Tried run by run: see links.ts. */
const STORAGE_PATH = /(?:workspaces|mailboxes)\/[A-Za-z0-9_-]{1,128}\/[^\s"'<>]/;
const RUN = /[^\s"'<>]+/g;
const removeStoragePaths = (value: string) =>
  value.replace(RUN, (run) => (STORAGE_PATH.test(run) ? "[stored file]" : run));
/** Keys that hold a member's id. */
export const MEMBER_KEY = /(ById|^authorId|^userId|^ownerId|^actorId|^interviewerId|^reviewerId)$/;
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Makes a value fit to hand over: team members read as their role unless the
 * reviewer chose names, working links and storage locations are removed.
 */
export function createScrubber(input: {
  members: readonly Member[];
  includeNames: boolean;
  labelOf: (member: Member, number: number) => string;
  formerLabel: string;
  /** The person the export is about is never replaced. */
  candidate: { name: string; email: string };
}) {
  const sorted = [...input.members].sort((a, b) => a.userId.localeCompare(b.userId));
  const byId = new Map(
    sorted.map((member, index) => [member.userId, input.includeNames ? member.name || member.email : input.labelOf(member, index + 1)]),
  );
  const mentions = new Map<string, string>();
  if (!input.includeNames) {
    for (const member of sorted) {
      const label = byId.get(member.userId)!;
      if (member.email.toLowerCase() !== input.candidate.email.toLowerCase()) {
        mentions.set(member.email.toLowerCase(), label);
      }
      const name = member.name.trim();
      // A single word is too likely to be an ordinary one.
      if (name.includes(" ") && name.toLowerCase() !== input.candidate.name.toLowerCase()) {
        mentions.set(name.toLowerCase(), label);
      }
    }
  }
  const pattern = mentions.size
    ? new RegExp(`(?<![\\p{L}\\p{N}._+-])(${[...mentions.keys()].sort((a, b) => b.length - a.length).map(escape).join("|")})(?![\\p{L}\\p{N}_+-])`, "giu")
    : null;

  const text = (value: string) => {
    const safe = removeStoragePaths(removeWorkingLinks(value));
    return pattern ? safe.replace(pattern, (found) => mentions.get(found.toLowerCase()) ?? found) : safe;
  };

  const scrub = (value: unknown, key = ""): unknown => {
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value.map((item) => scrub(item, key));
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([name, item]) => name !== "candidateId" && !PRIVATE_KEY.test(name) && item !== undefined)
          .map(([name, item]) => [name, scrub(item, name)]),
      );
    }
    if (typeof value !== "string") return value;
    if (NAME_KEY.test(key)) return text(safeFileName(value));
    const member = byId.get(value);
    if (member) return member;
    return MEMBER_KEY.test(key) ? input.formerLabel : text(value);
  };
  return (fields: Record<string, unknown>) => scrub(fields) as Record<string, unknown>;
}
