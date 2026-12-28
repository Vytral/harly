import "server-only";

import { safeFetchHttp } from "@/lib/ssrf";
import { maxResumeFileSize } from "@/lib/storage-validation";

import { ProviderError, retryAfterMs } from "./sources/http";
import type { ResumeRef } from "./sources/types";

const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 30_000;

/** The file cannot be taken: too large, gone, or not where a download may go. */
export class FileRefused extends Error {
  constructor(readonly code: "file_too_large" | "file_unavailable" | "file_blocked" | "file_unsupported") {
    super(code);
  }
}

/**
 * Downloads a URL a source handed out. The address is resolved, checked and
 * pinned at every hop, so it can never reach this server's network, and the
 * source's authorization never follows a redirect to another host.
 */
export async function downloadResume(ref: ResumeRef): Promise<Buffer> {
  let url: URL;
  try {
    url = new URL(ref.url);
  } catch {
    throw new FileRefused("file_blocked");
  }
  const origin = url.origin;
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (url.protocol !== "https:") throw new FileRefused("file_blocked");
    let response: Response;
    try {
      response = await safeFetchHttp(url.toString(), { headers: url.origin === origin ? ref.headers : undefined, signal });
    } catch (error) {
      if (error instanceof Error && /blocked|Node\.js deployment|credentials/.test(error.message)) {
        throw new FileRefused("file_blocked");
      }
      throw new ProviderError("The file could not be downloaded.", "transient");
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) break;
      if (!URL.canParse(location, url)) break;
      url = new URL(location, url);
      continue;
    }
    if (response.status === 429 || response.status >= 500) {
      await response.body?.cancel();
      throw new ProviderError("The file could not be downloaded.", "transient", retryAfterMs(response) ?? undefined);
    }
    if (!response.ok || !response.body) break;
    return readLimited(response.body, maxResumeFileSize);
  }
  throw new FileRefused("file_unavailable");
}

async function readLimited(body: ReadableStream<Uint8Array>, limit: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks);
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new FileRefused("file_too_large");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof FileRefused) throw error;
    throw new ProviderError("The file could not be downloaded.", "transient");
  }
}
