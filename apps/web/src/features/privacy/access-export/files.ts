import type { AccessFile } from "@/features/candidates/lifecycle/contract";

export type PlannedFile = AccessFile & { section: string; path: string; part: number };

/** A download holds at most this much, so it fits in a browser and a ZIP without ZIP64. */
export const PART_LIMITS = { bytes: 200 * 1024 * 1024, files: 500 };
export type PartLimits = typeof PART_LIMITS;

function safeName(name: string) {
  const cleaned = name
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, "-")
    .replace(/^[.\s-]+/, "")
    .trim();
  const dot = cleaned.lastIndexOf(".");
  const extension = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : "";
  return `${cleaned.slice(0, cleaned.length - extension.length).slice(0, 80) || "file"}${extension}`;
}

/** Where each file goes, and in which part. A file larger than a part goes alone. */
export function planFiles(
  files: ReadonlyArray<AccessFile & { section: string }>,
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
    return { ...file, part, path: `files/${file.section}/${index + 1}-${safeName(file.name)}` };
  });
}
