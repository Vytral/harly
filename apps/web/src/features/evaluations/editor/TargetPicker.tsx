"use client";

import { useEffect, useState } from "react";

import { listPreviewApplicationsAction } from "./actions";

export type Applications = Extract<
  Awaited<ReturnType<typeof listPreviewApplicationsAction>>,
  { success: true }
>["data"];

/** The job's past applications, for those who may read them; null while loading. */
export function usePreviewApplications(jobId: string, allowed: boolean) {
  const [applications, setApplications] = useState<Applications | null>(allowed ? null : []);
  useEffect(() => {
    if (!allowed) return;
    let current = true;
    listPreviewApplicationsAction(jobId)
      .then((result) => current && setApplications(result.success ? result.data : []))
      .catch(() => current && setApplications([]));
    return () => {
      current = false;
    };
  }, [jobId, allowed]);
  return applications;
}
