import { parseDraftContent, type DraftContent } from "./content";

/**
 * The draft kept in this browser. Rules:
 * - kept at most 7 days after the last change, and removed once sent;
 * - restored on its own only in the tab that wrote it, within 30 minutes (a
 *   reload, a lost connection, a phone that discarded the tab);
 * - otherwise nothing of it is shown until the person types the email address it
 *   holds; a draft without an address is dropped instead;
 * - "do not keep on this device" removes it and stops writing for this tab.
 */
export const LOCAL_DRAFT_TTL_MS = 7 * 86_400_000;
export const LOCAL_DRAFT_AUTO_MS = 30 * 60_000;

export type LocalDraft = { savedAt: number; content: DraftContent; handle?: string };

export type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const localDraftKey = (workspaceSlug: string | undefined, jobSlug: string) =>
  `harly:apply-draft:${workspaceSlug ?? ""}/${jobSlug}`;
/** A signed-in candidate's drafts are theirs alone, and end when they sign out. */
const PORTAL_DRAFTS = "harly:apply-draft:portal:";
export const portalDraftKey = (candidateId: string, workspaceSlug: string | undefined, jobSlug: string) =>
  `${PORTAL_DRAFTS}${candidateId}/${workspaceSlug ?? ""}/${jobSlug}`;

const tabKey = (key: string) => `${key}:tab`;
const offKey = (key: string) => `${key}:off`;

/** Storage throws in some private modes: the form then simply keeps nothing. */
function quietly<T>(run: () => T, fallback: T): T {
  try {
    return run();
  } catch {
    return fallback;
  }
}

export function clearLocalDraft(local: DraftStore, session: DraftStore, key: string) {
  quietly(() => {
    local.removeItem(key);
    session.removeItem(tabKey(key));
  }, undefined);
}

export const isKeepingOff = (session: DraftStore, key: string) =>
  quietly(() => session.getItem(offKey(key)) === "1", false);

export function setKeepingOff(local: DraftStore, session: DraftStore, key: string, off: boolean) {
  quietly(() => {
    if (off) session.setItem(offKey(key), "1");
    else session.removeItem(offKey(key));
  }, undefined);
  if (off) clearLocalDraft(local, session, key);
}

export function writeLocalDraft(local: DraftStore, session: DraftStore, key: string, draft: LocalDraft) {
  quietly(() => {
    local.setItem(key, JSON.stringify(draft));
    session.setItem(tabKey(key), "1");
  }, undefined);
}

export function clearPortalDrafts(local: Storage, session: Storage) {
  quietly(() => {
    for (const store of [local, session]) {
      for (const key of Object.keys(store)) if (key.startsWith(PORTAL_DRAFTS)) store.removeItem(key);
    }
  }, undefined);
}

/** Tells other tabs the application went out, then removes the draft. */
export function markSent(local: DraftStore, session: DraftStore, key: string) {
  quietly(() => local.setItem(key, JSON.stringify({ sent: true, at: Date.now() })), undefined);
  clearLocalDraft(local, session, key);
}

export const isSentMarker = (raw: string | null) =>
  quietly(() => (JSON.parse(raw ?? "null") as { sent?: boolean } | null)?.sent === true, false);

export type LocalRestore =
  | { mode: "none" }
  | { mode: "auto"; draft: LocalDraft }
  | { mode: "ask"; draft: LocalDraft };

export function readLocalDraft(
  local: DraftStore,
  session: DraftStore,
  key: string,
  now = Date.now(),
): LocalRestore {
  const stored = quietly(() => {
    const value = JSON.parse(local.getItem(key) ?? "null") as Partial<LocalDraft> | null;
    const content = value && parseDraftContent(value.content);
    return content && typeof value.savedAt === "number"
      ? { savedAt: value.savedAt, content, handle: value.handle }
      : null;
  }, null);
  if (stored && now - stored.savedAt < LOCAL_DRAFT_TTL_MS) {
    const sameTab = quietly(() => session.getItem(tabKey(key)) === "1", false);
    if (sameTab && now - stored.savedAt < LOCAL_DRAFT_AUTO_MS) return { mode: "auto", draft: stored };
    if (stored.content.fields.email?.trim()) return { mode: "ask", draft: stored };
  }
  clearLocalDraft(local, session, key);
  return { mode: "none" };
}

export const sameAddress = (a: string | undefined, b: string | undefined) =>
  Boolean(a?.trim()) && a!.trim().toLowerCase() === b?.trim().toLowerCase();
