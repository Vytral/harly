import { describe, expect, it } from "vitest";

import { startResumeSelection } from "./resume-selection";

describe("resume selection", () => {
  it("invalidates an upload when the candidate removes the selected resume", () => {
    const selection = { current: 0 };
    const oldUploadIsCurrent = startResumeSelection(selection);
    expect(oldUploadIsCurrent()).toBe(true);

    startResumeSelection(selection);
    expect(oldUploadIsCurrent()).toBe(false);
  });

  it("rejects out-of-order upload and autofill completions after replacement", () => {
    const selection = { current: 0 };
    const firstIsCurrent = startResumeSelection(selection);
    expect(firstIsCurrent()).toBe(true);
    const replacementIsCurrent = startResumeSelection(selection);
    expect(replacementIsCurrent()).toBe(true);
    expect(firstIsCurrent()).toBe(false);
  });
});
