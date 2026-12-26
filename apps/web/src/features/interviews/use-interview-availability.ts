"use client";

import { useEffect, useState } from "react";

import {
  createAvailabilityChecker,
  type AvailabilityQuery,
  type AvailabilityState,
} from "@/features/interviews/availability-check";
import { getBrowserTimeZone } from "@/features/interviews/shared";
import { checkAvailability } from "@/lib/gcal/availability";

export type InterviewAvailability = AvailabilityState<
  Awaited<ReturnType<typeof checkAvailability>>
>;

/**
 * Checks availability again whenever anything in the query changes, so no field
 * has to remember to ask. Pass null to check nothing.
 */
export function useInterviewAvailability(
  query: AvailabilityQuery | null,
): InterviewAvailability {
  const [state, setState] = useState<InterviewAvailability>({ status: "idle" });
  const [run] = useState(() =>
    createAvailabilityChecker({
      check: checkAvailability,
      timeZone: getBrowserTimeZone,
      onState: setState,
    }),
  );
  const key = query ? JSON.stringify(query) : "";
  useEffect(() => {
    void run(key ? (JSON.parse(key) as AvailabilityQuery) : null);
  }, [key, run]);
  return state;
}
