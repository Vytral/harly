"use client";

import { startTransition, useActionState, useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";

/** Why a request never produced an answer. `outdated`: the server was deployed since the page loaded. */
export type SafeActionError = "offline" | "failed" | "outdated";

export type SafeActionFailure = { error: SafeActionError; message: string };

const NETWORK_ERROR = /failed to fetch|load failed|networkerror|network request failed/i;

/** Classifies a rejected request. Next's redirect and notFound signals are thrown again. */
export function classifyActionError(error: unknown, online = true): SafeActionError {
  unstable_rethrow(error);
  if (!online) return "offline";
  if (isUnrecognizedAction(error)) return "outdated";
  return error instanceof TypeError && NETWORK_ERROR.test(error.message) ? "offline" : "failed";
}

function isUnrecognizedAction(error: unknown): boolean {
  return error instanceof Error && unstable_isUnrecognizedActionError(error as never);
}

/**
 * `useActionState` for a request that may not arrive. A rejection (offline, 500,
 * deploy skew) keeps the previous state, reports `failure` and leaves the form
 * as typed, instead of reaching the error boundary. Submits made while one is in
 * flight are dropped.
 *
 * The returned dispatch works as `<form action>`, as an `onSubmit` handler's
 * callee and from a click.
 */
export function useSafeAction<S, P>(
  action: (previous: Awaited<S>, payload: P) => Promise<S>,
  initial: Awaited<S>,
): [state: Awaited<S>, dispatch: (payload: P) => void, pending: boolean, failure: SafeActionFailure | null] {
  const t = useTranslations("ui.safeAction");
  const inFlight = useRef(false);
  // React resets a `<form action>` once its action settles; after a failure that
  // would throw away what the user typed.
  const guarded = useRef<HTMLFormElement | null>(null);
  const keepValues = useRef((event: Event) => event.preventDefault());

  const [result, run, pending] = useActionState(
    async (
      previous: { state: Awaited<S>; error: SafeActionError | null },
      request: { payload: P; form: HTMLFormElement | null },
    ) => {
      try {
        const state = await action(previous.state, request.payload);
        return { state: state as Awaited<S>, error: null };
      } catch (error) {
        const kind = classifyActionError(error, navigator.onLine);
        console.error(error);
        guarded.current = request.form;
        request.form?.addEventListener("reset", keepValues.current);
        return { state: previous.state, error: kind };
      } finally {
        inFlight.current = false;
      }
    },
    { state: initial, error: null as SafeActionError | null },
  );

  function unguard() {
    guarded.current?.removeEventListener("reset", keepValues.current);
    guarded.current = null;
  }

  // Runs after React's own reset of the committed form.
  useEffect(() => {
    guarded.current?.removeEventListener("reset", keepValues.current);
    guarded.current = null;
  }, [result]);

  function dispatch(payload: P) {
    if (inFlight.current) return;
    inFlight.current = true;
    unguard();
    const event = window.event;
    const form = event?.type === "submit" && event.target instanceof HTMLFormElement ? event.target : null;
    startTransition(() => run({ payload, form }));
  }

  const failure = result.error && !pending ? { error: result.error, message: t(result.error) } : null;
  return [result.state, dispatch, pending, failure];
}
