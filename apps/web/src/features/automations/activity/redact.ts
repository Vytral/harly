/** What the older run views give about a record the viewer may not see. */
export function redactRun<T extends object>(run: T): T {
  return { ...run, triggerPayload: {}, conditionResult: null };
}

export function redactStep<T extends object>(step: T): T {
  return { ...step, actionInput: {}, result: {} };
}
