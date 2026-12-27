/**
 * Resume portraits are cropped with sharp, a native library that Cloudflare
 * Workers cannot load. The rest of Harly works there without it.
 */
export function resumePhotosSupported(): boolean {
  return process.env.HARLY_WORKERS_RUNTIME !== "1";
}
