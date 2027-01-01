"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";

import { toast } from "@/lib/notification-island/toast";

import { useRegisterDirty } from "./form-section";
import { classifyActionError, type SafeActionError, type SafeActionFailure } from "./use-safe-action";

type Job = () => Promise<unknown>;

/**
 * `useTransition` for a server request that may not arrive: a rejection keeps
 * the component mounted and comes back as `failure` instead of reaching the
 * error boundary. `undo` reverts an optimistic change. Unlike `useSafeAction` it
 * drops nothing, so one of these may serve several independent buttons.
 */
export function useSafeTransition(): [
  pending: boolean,
  start: (job: Job, undo?: () => void) => void,
  failure: SafeActionFailure | null,
] {
  const t = useTranslations("ui.safeAction");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<SafeActionError | null>(null);

  function start(job: Job, undo?: () => void) {
    setError(null);
    startTransition(async () => {
      try {
        await job();
      } catch (failed) {
        const kind = classifyActionError(failed, navigator.onLine);
        console.error(failed);
        undo?.();
        setError(kind);
      }
    });
  }

  return [pending, start, error && !pending ? { error, message: t(error) } : null];
}

/** `useSafeTransition` that reports a failure as a toast rather than inline. */
function useSafeToast(message: "toggleFailed" | "requestFailed") {
  const t = useTranslations("ui.safeAction");
  const [pending, start] = useSafeTransition();
  return [
    pending,
    (job: Job, undo?: () => void) =>
      start(job, () => {
        undo?.();
        toast.error(t(message));
      }),
  ] as const;
}

/** For instant switches: they revert and say so. */
export function useSafeToggle() {
  return useSafeToast("toggleFailed");
}

/** For buttons that save nothing typed: test, load, disconnect, revoke. */
export function useSafeRequest() {
  return useSafeToast("requestFailed");
}

/**
 * Guards a form that is not a `FormSection`: it is dirty while `values` differ
 * from how they started. Call the returned function after a successful save.
 */
export function useDirtyValues(values: unknown): () => void {
  const [dirty, markSaved] = useDirtyState(values);
  useRegisterDirty(dirty);
  return markSaved;
}

/** The same comparison without registering, for whoever passes `dirty` on itself. */
export function useDirtyState(values: unknown): [dirty: boolean, markSaved: () => void] {
  const snapshot = JSON.stringify(values);
  const [baseline, setBaseline] = useState<string | null>(snapshot);
  // Taken on the render after the save, when secret fields are already cleared.
  if (baseline === null) setBaseline(snapshot);
  return [baseline !== null && baseline !== snapshot, () => setBaseline(null)];
}
