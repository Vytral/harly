"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { JobApplicationConfig } from "@/features/jobs/config";

import { discardDraftAction, draftResumeExistsAction, openDraftAction } from "./actions";
import { hasChanges, isEmptyDraft, reconcileDraft, type DraftChanges, type DraftContent } from "./content";
import {
  clearLocalDraft,
  isKeepingOff,
  isSentMarker,
  localDraftKey,
  portalDraftKey,
  markSent,
  readLocalDraft,
  sameAddress,
  setKeepingOff,
  writeLocalDraft,
  type LocalDraft,
} from "./local";

export type RestoredDraft = {
  from: "device" | "link";
  savedAt: number;
  changes: DraftChanges | null;
  resumeMissing: boolean;
};

function subscribeOnline(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** The draft of one application form: kept in the browser, loaded from an emailed link. */
export function useApplicationDraft({
  jobSlug,
  workspaceSlug,
  config,
  consentText,
  content,
  onRestore,
  owner,
}: {
  jobSlug: string;
  workspaceSlug?: string;
  config: JobApplicationConfig;
  consentText: string;
  /** The form as it is now. */
  content: DraftContent;
  /** Fills only what is still empty. */
  onRestore: (content: DraftContent) => void;
  /** The signed-in candidate the form was filled for. */
  owner?: string;
}) {
  const key = owner
    ? portalDraftKey(owner, workspaceSlug, jobSlug)
    : localDraftKey(workspaceSlug, jobSlug);
  // What the profile filled in is not a draft: only a change to it is.
  const [untouched] = useState(() => (owner ? JSON.stringify(content) : null));
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const [ready, setReady] = useState(false);
  const [keeping, setKeepingState] = useState(true);
  const [pending, setPending] = useState<LocalDraft | null>(null);
  const [restored, setRestored] = useState<RestoredDraft | null>(null);
  const [linkFailed, setLinkFailed] = useState(false);
  const [sentElsewhere, setSentElsewhere] = useState(false);
  const [handle, setHandleState] = useState<string | undefined>();
  const sent = useRef(false);
  const started = useRef(false);
  const flush = useRef<() => void>(() => {});
  const written = useRef("");

  const restore = useCallback(
    async (draft: LocalDraft, from: "device" | "link") => {
      const reconciled = reconcileDraft(draft.content, config, consentText);
      let resumeMissing = false;
      const { resume } = reconciled.content;
      if (from === "device" && resume) {
        // Uploads that nothing uses are deleted after a day.
        const there = await draftResumeExistsAction({ jobSlug, workspaceSlug, key: resume.key }).catch(
          () => true,
        );
        if (!there) {
          resumeMissing = true;
          delete reconciled.content.resume;
        }
      }
      onRestore(reconciled.content);
      setHandleState(draft.handle);
      setRestored({
        from,
        savedAt: draft.savedAt,
        changes: hasChanges(reconciled.changes) ? reconciled.changes : null,
        resumeMissing,
      });
    },
    [config, consentText, jobSlug, workspaceSlug, onRestore],
  );

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      const { localStorage: local, sessionStorage: session } = window;
      setKeepingState(!isKeepingOff(session, key));
      const url = new URL(window.location.href);
      if (url.searchParams.get("draft") === "restore") {
        const opened = await openDraftAction({ jobSlug, workspaceSlug }).catch(() => null);
        url.searchParams.delete("draft");
        window.history.replaceState(null, "", url);
        if (opened) {
          await restore(
            { content: opened.content, handle: opened.handle, savedAt: Date.parse(opened.savedAt) },
            "link",
          );
          setReady(true);
          return;
        }
        // A reload of the same tab still has it here.
        setLinkFailed(true);
      }
      const found = readLocalDraft(local, session, key);
      // Their own key and their own session: no need to ask whose it is.
      if (found.mode === "auto" || (owner && found.mode === "ask")) {
        setLinkFailed(false);
        await restore(found.draft, "device");
      } else if (found.mode === "ask") {
        setPending(found.draft);
      }
      setReady(true);
    })();
  }, [jobSlug, workspaceSlug, key, owner, restore]);

  const json = JSON.stringify(content);
  useEffect(() => {
    if (!ready || !keeping) return;
    const write = () => {
      const current = JSON.parse(json) as DraftContent;
      if (sent.current || isEmptyDraft(current)) return;
      if (json === untouched) {
        clearLocalDraft(window.localStorage, window.sessionStorage, key);
        written.current = "";
        return;
      }
      // Someone else's draft waits for its owner; typing another address ends it.
      const email = current.fields.email?.trim() ?? "";
      if (pending) {
        if (!/^\S+@\S+\.\S+$/.test(email) || sameAddress(email, pending.content.fields.email)) return;
        setPending(null);
      }
      // Leaving the page is not a change: the age of a draft is that of its last one.
      const version = `${handle}:${json}`;
      if (written.current === version) return;
      written.current = version;
      writeLocalDraft(window.localStorage, window.sessionStorage, key, {
        savedAt: Date.now(),
        content: current,
        handle,
      });
    };
    flush.current = write;
    const timer = window.setTimeout(write, 400);
    return () => window.clearTimeout(timer);
  }, [json, ready, keeping, pending, handle, key, untouched]);

  useEffect(() => {
    // A phone that is locked or switches apps may never run the timer.
    const hidden = () => {
      if (document.visibilityState === "hidden") flush.current();
    };
    const leaving = () => flush.current();
    const storage = (event: StorageEvent) => {
      // Signed out in another tab: stop keeping what was just removed.
      if (owner && event.key === key && event.newValue === null) sent.current = true;
      if (event.key === key && isSentMarker(event.newValue)) {
        sent.current = true;
        setSentElsewhere(true);
      }
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leaving);
    window.addEventListener("storage", storage);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", leaving);
      window.removeEventListener("storage", storage);
    };
  }, [key, owner]);

  return {
    online,
    keeping,
    pending: pending ? { savedAt: pending.savedAt } : null,
    restored,
    linkFailed,
    sentElsewhere,
    handle,
    setHandle: setHandleState,
    setKeeping(next: boolean) {
      flush.current = () => {};
      written.current = "";
      setKeepingOff(window.localStorage, window.sessionStorage, key, !next);
      setKeepingState(next);
      if (!next) setPending(null);
    },
    /** True when `email` is the one the waiting draft holds, which restores it. */
    confirm(email: string): boolean {
      if (!pending || !sameAddress(email, pending.content.fields.email)) return false;
      setPending(null);
      void restore(pending, "device");
      return true;
    },
    discardPending() {
      clearLocalDraft(window.localStorage, window.sessionStorage, key);
      setPending(null);
    },
    /** Deletes what is kept, here and on the server, and empties the form. */
    async startOver() {
      sent.current = true;
      flush.current = () => {};
      clearLocalDraft(window.localStorage, window.sessionStorage, key);
      const email = content.fields.email ?? "";
      if (handle) await discardDraftAction({ jobSlug, workspaceSlug, handle, email }).catch(() => {});
      window.location.reload();
    },
    markSent() {
      sent.current = true;
      flush.current = () => {};
      markSent(window.localStorage, window.sessionStorage, key);
    },
  };
}
