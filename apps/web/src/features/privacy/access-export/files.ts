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

/** A name fit to show and to write: no path, no control or direction characters. */
export function safeFileName(name: string): string {
  const bare = /(?:workspaces|mailboxes)\//.test(name) ? `file${/\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? ""}` : name;
  const cleaned = bare
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/^[.\s-]+/, "")
    .replace(/[.\s]+$/, "");
  const dot = cleaned.lastIndexOf(".");
  const extension = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : "";
  return `${cleaned.slice(0, cleaned.length - extension.length).slice(0, 80) || "file"}${extension}`;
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
