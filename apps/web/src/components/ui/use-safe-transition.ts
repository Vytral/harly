"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { unstable_rethrow } from "next/navigation";

import { toast } from "@/lib/notification-island/toast";

import { useRegisterDirty } from "./form-section";
import { useSafeAction, type SafeActionFailure } from "./use-safe-action";

type Job = () => Promise<unknown>;

/**
 * `useTransition` for a server request that may not arrive: a rejection keeps
 * the component mounted and comes back as `failure` instead of reaching the
 * error boundary. `undo` reverts an optimistic change.
 */
export function useSafeTransition(): [
  pending: boolean,
  start: (job: Job, undo?: () => void) => void,
  failure: SafeActionFailure | null,
] {
  const [, run, pending, failure] = useSafeAction(
    async (_: null, [job, undo]: [Job, (() => void) | undefined]) => {
      try {
        await job();
      } catch (error) {
        unstable_rethrow(error);
        undo?.();
        throw error;
      }
      return null;
    },
    null,
  );
  return [pending, (job, undo) => run([job, undo]), failure];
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
  const snapshot = JSON.stringify(values);
  const [baseline, setBaseline] = useState<string | null>(snapshot);
  // Taken on the render after the save, when secret fields are already cleared.
  if (baseline === null) setBaseline(snapshot);
  useRegisterDirty(baseline !== null && baseline !== snapshot);
  return () => setBaseline(null);
}
