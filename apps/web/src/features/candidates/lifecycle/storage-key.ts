import { resumeKeyFromUrl } from "@/lib/resume/storage-key";
import { isWorkspaceStorageKey } from "@/lib/storage-validation";

export function workspaceStorageKeyFromUrl(
  workspaceId: string,
  fileUrl: string,
) {
  const resumeKey = resumeKeyFromUrl(fileUrl);
  if (resumeKey && isWorkspaceStorageKey(workspaceId, resumeKey, "resumes")) {
    return resumeKey;
  }

  const path = fileUrl.startsWith("/")
    ? fileUrl
    : (() => {
        try {
          return new URL(fileUrl).pathname;
        } catch {
          return fileUrl;
        }
      })();
  const marker = path.indexOf("workspaces/");
  const key = marker >= 0 ? path.slice(marker) : null;
  return key && isWorkspaceStorageKey(workspaceId, key, "images") ? key : null;
}
