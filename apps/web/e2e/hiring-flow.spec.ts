import { expect, test } from "./test-fixtures";
import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { eq } from "drizzle-orm";
import { createDatabaseClient, jobs, jobStages } from "@harly/db";
import { simpleParser } from "mailparser";

import { E2E_DATABASE_URL, E2E_SMTP_CAPTURE, FIXTURE, STAGE_KINDS, STAGE_NAMES } from "./constants";
import { readHiringState } from "./db";

// Hiring fills the job's only opening and closes it, so this flow hires into a
// job of its own and leaves the shared one open for the other specs.
const jobId = randomUUID();
const jobSlug = `hiring-flow-${jobId.slice(0, 8)}`;
const stageIds = STAGE_NAMES.map(() => randomUUID());

test.describe("candidate-to-hire native signing flow", () => {
  test.beforeAll(async () => {
    const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
    try {
      const [shared] = await db.select().from(jobs).where(eq(jobs.id, FIXTURE.jobId));
      await db.insert(jobs).values({ ...shared!, id: jobId, slug: jobSlug });
      await db.insert(jobStages).values(
        stageIds.map((id, order) => ({
          id,
          workspaceId: FIXTURE.workspaceId,
          jobId,
          name: STAGE_NAMES[order]!,
          kind: STAGE_KINDS[order]!,
          order,
          color: "#c8f560",
        })),
      );
    } finally {
      await sql.end({ timeout: 1 });
    }
  });
  test.afterAll(async () => {
    const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
    try {
      // Filling the opening already closed it; this covers a run that failed earlier.
      await db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, jobId));
    } finally {
      await sql.end({ timeout: 1 });
    }
  });

  test("candidate applies, recruiter reviews/interviews/decides, then candidate signs", async ({
    browser,
    page,
  }) => {
    test.setTimeout(180_000);

    // Candidate application is a public browser flow. The candidate portal
    // uses a separate context so recruiter and candidate cookies cannot leak.
    async function submitPublicApplication() {
      await page.goto(`/apply/${jobSlug}`);
      await page
        .locator('input[name="firstName"]')
        .fill(FIXTURE.candidateFirstName);
      await page
        .locator('input[name="lastName"]')
        .fill(FIXTURE.candidateLastName);
      await page.locator('input[name="email"]').fill(FIXTURE.candidateEmail);

      const consent = page.locator('input[type="checkbox"]');
      if (await consent.count()) {
        await consent.first().check();
      }

      await page
        .getByRole("button", { name: /submit application/i })
        .last()
        .click();
      await expect(
        page.getByText(/application (submitted|received|thank)/i).last(),
      ).toBeVisible({
        timeout: 30_000,
      });
      const portal = page.getByRole("link", { name: "Open the candidate portal" });
      await expect(portal).toHaveAttribute("href", "/portal/login");
      await expect(page.getByText(/application received\. the hiring team/i)).toBeVisible();
    }

    await submitPublicApplication();
    await expect
      .poll(async () => Boolean((await readHiringState(jobId)).application), {
        timeout: 30_000,
        message: "public application was not persisted",
      })
      .toBe(true);

    let state = await readHiringState(jobId);
    const applicationId = state.application?.id;
    const candidateId = state.candidate?.id;
    expect(applicationId).toBeTruthy();
    expect(candidateId).toBeTruthy();
    expect(state.consent?.granted).toBe(true);
    expect(state.application?.currentStageId).toBe(stageIds[0]);

    // A duplicate offers the same authenticated handoff and does not expose
    // whether this email already had an application.
    await submitPublicApplication();
    expect((await readHiringState(jobId)).application?.id).toBe(applicationId);

    // The recruiter authenticates through the real credential login form.
    await page.goto("/login");
    await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
    await page.locator("input#password").fill(FIXTURE.recruiterPassword);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 30_000 });
    const acceptCookies = page.getByRole("button", {
      name: "Accept all",
      exact: true,
    });
    if (await acceptCookies.isVisible()) {
      await acceptCookies.click();
    }

    // Open the candidate in the dashboard and confirm recruiter-facing review.
    await page.goto(`/dashboard/candidates/${candidateId}`, {
      timeout: 90_000,
    });
    await expect(
      page
        .getByText(`${FIXTURE.candidateFirstName} ${FIXTURE.candidateLastName}`)
        .first(),
    ).toBeVisible();

    async function moveTo(stageName: string, stageId: string) {
      const moveButton = page
        .getByRole("button", { name: `Move to ${stageName}`, exact: true })
        .last();
      await expect(moveButton).toBeVisible();
      const actionResponsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          Boolean(response.request().headers()["next-action"]),
        { timeout: 25_000 },
      );
      await moveButton.click();
      // A stage move asks first whether to email the candidate (off by
      // default). Confirm it without an email.
      const confirmMove = page.getByRole("dialog", {
        name: `Move to ${stageName}`,
        exact: true,
      });
      await expect(confirmMove).toBeVisible();
      await confirmMove.getByRole("button", { name: "Move", exact: true }).click();
      await expect(confirmMove).not.toBeVisible();
      await expect
        .poll(
          async () =>
            (await readHiringState(jobId)).application?.currentStageId ?? null,
          {
            timeout: 30_000,
            message: `application did not move to ${stageName}`,
          },
        )
        .toBe(stageId);
      const actionResponse = await actionResponsePromise;
      expect(
        actionResponse.status(),
        `server action response moving to ${stageName}`,
      ).toBe(200);

      // The database commit precedes the server action's completion and the
      // router refresh. Do not start a stage-specific action against stale
      // server-rendered props while the primary CTA still says "Moving…".
      await expect(
        page.getByRole("list", {
          name: `Pipeline progress: ${stageName}`,
          exact: true,
        }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(
        page.getByRole("button", { name: "Moving…", exact: true }),
      ).toHaveCount(0, {
        timeout: 30_000,
      });
    }

    // Review decision begins by advancing the application through the visible
    // recruiter pipeline controls.
    await moveTo("Screening", stageIds[1]);
    await moveTo("Interview", stageIds[2]);

    // Schedule the interview through the dashboard dialog, not by inserting an
    // interview row. Date/time are local browser values, picked with the date
    // picker (keyboard: today + 2 days) and the time select.
    const scheduleButton = page
      .getByRole("button", { name: "Schedule", exact: true })
      .last();
    await expect(scheduleButton).toBeVisible();
    await scheduleButton.click();
    const scheduleDialog = page.getByRole("dialog").last();
    await expect(
      scheduleDialog.getByRole("heading", { name: "Schedule interview" }),
    ).toBeVisible();
    await scheduleDialog.locator("#schedule-date").click();
    const calendar = page.getByRole("dialog", { name: "Choose a date" });
    await expect(calendar).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect(calendar).toBeHidden();
    await scheduleDialog.locator("#schedule-time").click();
    // 24-hour clocks show one 10:30; 12-hour clocks show 10:30 AM first.
    await page.getByRole("option", { name: /^10:30/ }).first().click();
    await scheduleDialog
      .locator("#schedule-location")
      .fill("https://meet.example.test/harly-e2e");
    await scheduleDialog
      .locator("#schedule-notes")
      .fill("E2E product sense interview");
    // "Schedule & send invite" when the candidate gets the invitation email.
    await scheduleDialog
      .getByRole("button", { name: /^Schedule( & send invite)?$/ })
      .click();
    await expect
      .poll(async () => Boolean((await readHiringState(jobId)).interview), {
        timeout: 30_000,
        message: "interview was not persisted from the dashboard dialog",
      })
      .toBe(true);
    state = await readHiringState(jobId);
    expect(state.interview?.status).toBe("scheduled");
    expect(state.interview?.mode).toBe("video");

    // Record the recruiter decision with the real evaluation drawer before
    // advancing to Offer.
    await page.getByRole("tab", { name: /Evaluation/ }).click();
    await page
      .getByRole("button", { name: "Add evaluation", exact: true })
      .click();
    const evaluationDrawer = page.getByRole("dialog").last();
    await expect(
      evaluationDrawer.getByRole("heading", { name: /Add evaluation/ }),
    ).toBeVisible();
    await evaluationDrawer
      .getByRole("button", { name: "Strong", exact: true })
      .click();
    await evaluationDrawer
      .getByRole("textbox", { name: "Comments" })
      .fill(
        "Strong product thinking and clear communication; recommend proceeding.",
      );
    await evaluationDrawer
      .getByRole("button", { name: "Save evaluation", exact: true })
      .click();
    await expect
      .poll(async () => Boolean((await readHiringState(jobId)).scorecard), {
        timeout: 30_000,
        message: "recruiter decision/evaluation was not persisted",
      })
      .toBe(true);
    expect((await readHiringState(jobId)).scorecard?.rating).toBe("strong");

    await moveTo("Offer", stageIds[3]);

    // Draft and send a native offer through the Offers tab. Sending includes
    // the recruiter-side PDF field placement UI.
    await page.getByRole("tab", { name: /Offers/ }).click();
    await page.getByRole("button", { name: "New offer", exact: true }).click();
    const offerDrawer = page.getByRole("dialog").last();
    await expect(
      offerDrawer.getByRole("heading", { name: "Create offer" }),
    ).toBeVisible();
    await offerDrawer.locator("#offer-title").fill("Product Engineer");
    await offerDrawer.locator("#offer-salary").fill("120000");
    await offerDrawer
      .locator("#offer-notes")
      .fill("Harly E2E native-signing offer");
    await offerDrawer
      .getByRole("button", { name: "Create offer", exact: true })
      .click();
    await expect
      .poll(async () => (await readHiringState(jobId)).offer?.status ?? null, {
        timeout: 30_000,
        message: "offer draft was not persisted",
      })
      .toBe("draft");

    await page
      .getByRole("button", { name: "Send offer", exact: true })
      .last()
      .click();
    const placementDialog = page.getByRole("dialog").last();
    await expect(
      placementDialog.getByRole("heading", { name: "Place signature fields" }),
    ).toBeVisible();
    // The PDF preview seeds one signature field once it loads.
    await expect(
      placementDialog
        .getByRole("region", { name: "Fields" })
        .getByRole("button", { name: "Remove field 1", exact: true }),
    ).toBeVisible({ timeout: 30_000 });
    await placementDialog
      .getByRole("button", { name: "Send offer", exact: true })
      .click();
    await expect
      .poll(async () => (await readHiringState(jobId)).offer?.status ?? null, {
        timeout: 30_000,
        message: "native offer was not sent",
      })
      .toBe("sent");
    state = await readHiringState(jobId);
    expect(state.offer?.esignSubmissionId).toMatch(/^native:/);

    // Candidate portal login is also a real UI flow. The local SMTP server
    // captures the actual email sent by the portal action; the test follows
    // that one-time link in the browser instead of querying a token directly.
    const candidatePage = await browser.newPage();
    const captureOffset = captureSize();
    // Signed out, following the offer link: sign-in must lead back to the offer.
    await candidatePage.goto(`/portal/applications/${applicationId}`, {
      waitUntil: "domcontentloaded",
    });
    await expect(candidatePage).toHaveURL(/\/portal\/login\?next=/);
    const acceptCandidateCookies = candidatePage.getByRole("button", {
      name: "Accept all",
      exact: true,
    });
    await expect(acceptCandidateCookies).toBeVisible();
    await acceptCandidateCookies.click();
    await candidatePage
      .locator('input[name="email"]')
      .fill(FIXTURE.candidateEmail);
    await candidatePage
      .getByRole("button", { name: "Email me a sign-in link", exact: true })
      .click();
    await expect(
      candidatePage.getByText("Check your inbox", { exact: true }),
    ).toBeVisible({
      timeout: 30_000,
    });
    const magicLink = await waitForMagicLink(captureOffset);
    // Opening the link only shows a confirmation page; the one-time token is
    // used when the candidate presses the button (so mail scanners can't burn it).
    await candidatePage.goto(magicLink, { waitUntil: "domcontentloaded" });
    await expect(
      candidatePage.getByRole("heading", { name: "Confirm sign-in", exact: true }),
    ).toBeVisible({ timeout: 30_000 });
    await candidatePage
      .getByRole("button", { name: "Sign in", exact: true })
      .click();
    await expect(candidatePage).toHaveURL(
      new RegExp(`/portal/applications/${applicationId}$`),
      { timeout: 30_000 },
    );
    await expect(
      candidatePage.getByText("You have an offer to sign", { exact: true }),
    ).toBeVisible({
      timeout: 30_000,
    });
    const offerId = state.offer?.id;
    expect(offerId).toBeTruthy();
    const letterResponsePromise = candidatePage.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url().endsWith(`/api/portal/offers/${offerId}/letter`),
      { timeout: 25_000 },
    );
    await candidatePage
      .getByRole("button", { name: "Review & sign", exact: true })
      .click();

    const signingDialog = candidatePage.getByRole("dialog").last();
    await expect(
      signingDialog.getByRole("heading", { name: "Sign your offer" }),
    ).toBeVisible();
    const letterResponse = await letterResponsePromise;
    expect(
      letterResponse.status(),
      "candidate offer letter endpoint status",
    ).toBe(200);
    expect(letterResponse.headers()["content-type"]).toMatch(
      /^application\/pdf\b/i,
    );
    await expect(signingDialog.locator('[data-page="1"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      signingDialog.locator('[data-page="1"] canvas[data-pdf-rendered="true"]'),
    ).toBeVisible({ timeout: 30_000 });
    await signingDialog
      .getByRole("button", { name: "Type", exact: true })
      .click();
    await signingDialog
      .getByLabel("Name", { exact: true })
      .fill("Ada Lovelace");
    const intent = signingDialog.getByRole("checkbox");
    await intent.click();
    await expect(intent).toHaveAttribute("aria-checked", "true");
    await signingDialog
      .getByRole("button", { name: "Sign offer", exact: true })
      .click();
    await expect(
      candidatePage.getByText("Offer accepted", { exact: true }),
    ).toBeVisible({
      timeout: 30_000,
    });

    await expect
      .poll(
        async () => {
          const finalState = await readHiringState(jobId);
          return (
            finalState.application?.status === "hired" &&
            finalState.application.currentStageId === stageIds[4] &&
            finalState.offer?.status === "accepted" &&
            finalState.envelope?.status === "completed" &&
            finalState.document?.signatureStatus === "signed"
          );
        },
        {
          timeout: 30_000,
          message: "native signing did not finalize the hiring state",
        },
      )
      .toBe(true);

    state = await readHiringState(jobId);
    expect(state.application?.status).toBe("hired");
    expect(state.application?.currentStageId).toBe(stageIds[4]);
    expect(state.offer?.status).toBe("accepted");
    expect(state.envelope?.provider).toBe("native");
    expect(state.envelope?.status).toBe("completed");
    expect(state.document?.signatureProvider).toBe("native");
    expect(state.document?.signatureStatus).toBe("signed");

    await candidatePage.close();
  });
});

function captureSize() {
  try {
    return statSync(E2E_SMTP_CAPTURE).size;
  } catch {
    return 0;
  }
}

async function waitForMagicLink(offset: number) {
  const deadline = Date.now() + 30_000;
  // Emails link to the confirmation page; links sent before it existed point at
  // the API route, which redirects to the same page.
  const pattern =
    /https?:\/\/[^\s"'<>]+\/(?:portal\/magic|api\/portal\/auth\/magic)\?token=[A-Za-z0-9_-]+(?:&(?:amp;)?next=[A-Za-z0-9%._-]+)?/;

  while (Date.now() < deadline) {
    try {
      const raw = readFileSync(E2E_SMTP_CAPTURE, "utf8").slice(offset);
      const message = raw.replace(/^\s*---HARLY_E2E_MESSAGE---\s*/, "");
      const parsed = await simpleParser(message);
      const decoded = [parsed.text, parsed.html].filter(Boolean).join("\n");
      const match = decoded.match(pattern);
      if (match?.[0]) {
        return match[0].replaceAll("&amp;", "&");
      }
    } catch {
      // The SMTP process may not have flushed its first capture yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `No portal magic link appeared in ${E2E_SMTP_CAPTURE} after the portal form submission.`,
  );
}
