import type { AccessFile } from "@/features/candidates/lifecycle/contract";

/** `hash` is of the bytes reviewed; null when they could not be read. */
export type SectionFile = AccessFile & { section: string; hash?: string | null };
export type PlannedFile = SectionFile & { path: string; part: number };

/** A download holds at most this much, so it fits in a browser and a ZIP without ZIP64. */
export const PART_LIMITS = { bytes: 200 * 1024 * 1024, files: 500 };
export type PartLimits = typeof PART_LIMITS;

/** Extensions that open as a document or a picture and run nothing when opened from disk. */
const INERT = new Set(
  "pdf doc docx odt rtf txt md csv xls xlsx ods ppt pptx odp png jpg jpeg gif webp heic bmp tif tiff ics eml msg zip mp3 mp4 mov wav".split(" "),
);

const encoder = new TextEncoder();

/** As many whole characters as fit, so no file system refuses the name. */
function cut(value: string, characters: number, bytes: number): string {
  let out = "";
  let used = 0;
  let count = 0;
  for (const character of value) {
    used += encoder.encode(character).length;
    count += 1;
    if (count > characters || used > bytes) break;
    out += character;
  }
  return out;
}

const trimmed = (value: string) => {
  let end = value.length;
  while (end > 0 && (value[end - 1] === "." || /\s/.test(value[end - 1]!))) end -= 1;
  return value.slice(0, end);
};

/** A name fit to show and to write: no path, no control or direction characters. */
export function safeFileName(name: string): string {
  // A stored name may be huge or hold half a character.
  const whole = name.slice(-1000).toWellFormed();
  const bare = /(?:workspaces|mailboxes)\//.test(whole) ? `file${/\.[A-Za-z0-9]{1,8}$/.exec(whole)?.[0] ?? ""}` : whole;
  const cleaned = trimmed(
    bare
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\uFFFD]+/gu, "")
      .replace(/[\\/:*?"<>|]+/g, "-")
      .replace(/^[.\s-]+/, ""),
  );
  const dot = cleaned.lastIndexOf(".");
  const extension = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : "";
  // 180 bytes of name and at most 48 of extension leave room for the number and ".txt".
  return `${cut(cleaned.slice(0, cleaned.length - extension.length), 80, 180) || "file"}${extension}`;
}

/**
 * The name inside the archive. Anything that could run when opened from the
 * document (a web page, a drawing with scripts, an unknown type) is written as
 * text.
 */
export function archiveName(name: string): string {
  const safe = safeFileName(name);
  const extension = safe.includes(".") ? safe.slice(safe.lastIndexOf(".") + 1).toLowerCase() : "";
  return INERT.has(extension) ? safe : `${safe}.txt`;
}

/** Where each file goes, and in which part. A file larger than a part goes alone. */
export function planFiles(
  files: ReadonlyArray<SectionFile>,
  limits: PartLimits = PART_LIMITS,
): PlannedFile[] {
  let part = 1;
  let bytes = 0;
  let count = 0;
  return files.map((file, index) => {
    const size = file.size ?? 0;
    if (count > 0 && (bytes + size > limits.bytes || count >= limits.files)) {
      part += 1;
      bytes = 0;
      count = 0;
    }
    bytes += size;
    count += 1;
    return { ...file, part, path: `files/${file.section}/${index + 1}-${archiveName(file.name)}` };
  });
}
