"use client";

import { createContext, useContext } from "react";

import { JobAlertForm, type JobAlertFormProps } from "./JobAlertForm";

const JobAlertContext = createContext<JobAlertFormProps | null>(null);

/** Carries the form past the templates to the footer of the board. */
export const JobAlertProvider = JobAlertContext.Provider;

export function JobAlertSlot({ legalBasePath }: { legalBasePath: string }) {
  const form = useContext(JobAlertContext);
  return form ? <JobAlertForm {...form} legalBasePath={legalBasePath} /> : null;
}
