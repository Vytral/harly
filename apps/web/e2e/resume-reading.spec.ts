import { randomUUID } from "node:crypto";

import { buildResumePdf, FIXTURE_RESUME_LINES } from "../src/lib/resume/__fixtures__/build-resume-files";
import { FIXTURE } from "./constants";
import { openFixtureJob, setFixtureApplicationConfig } from "./db";
import { expect, test } from "./test-fixtures";

// The only browser test that needs the file reader: on a production build a
// resume that is not read in its own process is not read at all.
test("an uploaded resume is read and fills in the application", async ({ page }) => {
  const restoreJob = await openFixtureJob();
  const previous = await setFixtureApplicationConfig((current) => {
    const sections = current.sections as Record<string, Record<string, unknown>>;
    return {
      ...current,
      sections: { ...sections, profile: { ...sections.profile, resume: { visibility: "optional" } } },
    };
  });

  try {
    // A file of its own each run, so nothing about an earlier one applies.
    const resume = await buildResumePdf([...FIXTURE_RESUME_LINES, `Reference ${randomUUID()}`]);
    const email = FIXTURE_RESUME_LINES.join("\n").match(/[\w.+-]+@[\w.-]+\.\w+/)![0];

    await page.goto(`/apply/${FIXTURE.jobSlug}`);
    await page.locator("#resumeFile").setInputFiles({ name: "resume.pdf", mimeType: "application/pdf", buffer: resume });

    // What was read is shown for the candidate to accept before it fills the form.
    await expect(page.getByRole("textbox", { name: "Email", exact: true })).toHaveValue(email, { timeout: 30_000 });
  } finally {
    await setFixtureApplicationConfig(() => previous);
    await restoreJob();
  }
});
