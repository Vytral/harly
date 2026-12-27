"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";

import { candidates, db } from "@harly/db";
import {
  createApplication,
  getApplicationConflictCode,
  type CreateApplicationFailureCode,
} from "@/features/applications/create-application";
import { getPortalJobApplicationContext } from "@/features/applications/data";
import { clearDraftsAfterSubmit } from "@/features/applications/drafts/submitted";
import { verifyResumeUpload } from "@/features/applications/resume-upload";
import {
  readApplicationForm,
  type ApplyJobActionState,
} from "@/features/applications/submitted-form";
import { recordSelfIdentification } from "@/features/compliance/self-id-store";
import { getLocale, getTranslations } from "@/i18n/server";
import { HONEYPOT_FIELD, isHoneypotTripped } from "@/lib/honeypot";
import { createLogger } from "@/lib/logger";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";
import { passesPortalRateLimit } from "@/lib/portal-rate-limit";
import { clientIp } from "@/server/api/ratelimit";

import { findOwnResumeFile } from "./apply";

const log = createLogger("portal-apply");

/**
 * A signed-in candidate applies with the same form, and the same rules, as the
 * public page. The session says who applies; nothing in the request can.
 */
export async function submitPortalApplicationAction(
  input: { jobId: string },
  _previousState: ApplyJobActionState,
  formData: FormData,
): Promise<ApplyJobActionState> {
  const t = await getTranslations("server.portal.actions");
  const refused = (message: string): ApplyJobActionState => ({ status: "error", message });
  if (isHoneypotTripped(formData.get(HONEYPOT_FIELD))) return refused(t("unauthorized"));
  try {
    const token = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
    const session = token ? await resolvePortalSession(token) : null;
    if (!session) return refused(t("sessionExpired"));
    // The page was filled with one person's profile: never send it as another.
    if (formData.get("portalPerson") !== session.candidateId) return refused(t("sessionChanged"));
    const { workspaceId, candidateId } = session;
    if (!(await passesPortalRateLimit(`portal-apply:${candidateId}`, [{ limit: 10, windowMs: 60_000 }]))) {
      return refused(t("tooManyAttempts"));
    }

    const job = await getPortalJobApplicationContext({
      jobId: input.jobId,
      workspaceId,
      locale: await getLocale(),
    });
    if (!job) return refused(t("jobNotOpen"));
    const [candidate] = await db
      .select({ email: candidates.email, avatarUrl: candidates.avatarUrl })
      .from(candidates)
      .where(
        and(
          eq(candidates.id, candidateId),
          eq(candidates.workspaceId, workspaceId),
          isNull(candidates.deletedAt),
          isNull(candidates.anonymizedAt),
        ),
      )
      .limit(1);
    if (!candidate) return refused(t("unauthorized"));
    formData.set("email", candidate.email);

    const sections = job.applicationConfig.sections;
    // The resume on file is looked up here: the browser only says which it saw.
    const onFileId = formData.get("reuseResumeId");
    const reuseResume =
      typeof onFileId === "string" && onFileId !== "" && sections.profile.resume.visibility !== "disabled";
    if (reuseResume) {
      const own = await findOwnResumeFile(session);
      const verified =
        own?.id === onFileId
          ? await verifyResumeUpload({ workspaceId, key: own.key, fileName: own.fileName })
          : null;
      if (!verified) return refused(t("resumeGone"));
      formData.set("resumeUrl", verified.fileUrl);
      formData.set("resumeKey", verified.key);
      formData.set("resumeFileName", verified.fileName);
      formData.set("resumeFileType", verified.fileType);
      formData.set("resumeFileSize", String(verified.fileSize));
    }
    // The profile photo is not a new upload, so the upload rule does not apply to it.
    const reusePhoto =
      formData.get("reuseProfilePhoto") === "1" &&
      Boolean(candidate.avatarUrl) &&
      sections.personal.photo.visibility !== "disabled";
    if (reusePhoto) formData.set("photoUrl", "");
    const checked = reusePhoto
      ? {
          ...job,
          applicationConfig: {
            ...job.applicationConfig,
            sections: { ...sections, personal: { ...sections.personal, photo: { visibility: "optional" as const } } },
          },
        }
      : job;

    const read = await readApplicationForm(
      formData,
      // The version the page showed is that of the job's own form.
      { ...checked, formVersionConfig: job.applicationConfig },
      {
        t: await getTranslations("server.applications.actions"),
        tValidation: await getTranslations("server.applications.validation"),
      },
    );
    if (!read.ok) return read.state;
    const { data, selfId, consentGiven } = read;
    if (reusePhoto) data.photoUrl = candidate.avatarUrl!;

    const requestHeaders = await headers();
    const ipAddress = clientIp({
      headers: new Headers({
        "x-forwarded-for": requestHeaders.get("x-forwarded-for") ?? "",
        "x-real-ip": requestHeaders.get("x-real-ip") ?? "",
      }),
    } as Request);
    const result = await createApplication({
      workspaceId,
      jobId: job.id,
      channel: "portal",
      candidate: {
        kind: "existing",
        candidateId,
        form: { values: data, saveToProfile: formData.get("saveToProfile") === "true" },
      },
      submission: {
        coverLetter: data.coverLetter ?? null,
        questionAnswers: data.questionAnswers,
        resume: data.resumeKey
          ? {
              key: data.resumeKey,
              fileName: data.resumeFileName,
              fileType: data.resumeFileType,
              fileSize: data.resumeFileSize,
            }
          : null,
        resumeOnFile: reuseResume,
        consent: {
          given: consentGiven,
          ipAddress,
          userAgent: requestHeaders.get("user-agent") ?? null,
        },
      },
      locale: await getLocale(),
    });
    if (!result.ok) return refused(failureMessage(t, result.code));

    await clearDraftsAfterSubmit({
      workspaceId,
      jobId: job.id,
      email: candidate.email,
      handle: formData.get("draftHandle"),
      created: true,
    });
    if (selfId?.ok && selfId.demographics) {
      try {
        await recordSelfIdentification({ workspaceId, candidateId, demographics: selfId.demographics });
      } catch (error) {
        // The application is in; losing the optional answers must not fail it.
        log.error({ error }, "Could not store voluntary self-identification");
      }
    }
    revalidatePath("/dashboard/candidates");
    return { status: "success", applicationId: result.application.id };
  } catch (error) {
    const conflict = getApplicationConflictCode(error);
    if (conflict) return refused(failureMessage(t, conflict));
    log.error({ error }, "submitPortalApplicationAction failed");
    return refused(t("submitFailed"));
  }
}

function failureMessage(t: (key: string) => string, code: CreateApplicationFailureCode): string {
  switch (code) {
    case "jobNotFound":
    case "jobNotOpen":
      return t("jobNotOpen");
    case "alreadyApplied":
      return t("alreadyApplied");
    case "notAccepting":
      return t("pipelineNotConfigured");
    case "resumeInvalid":
    case "resumeRequired":
      return t("resumeInvalid");
    case "consentRequired":
      return t("consentRequired");
    case "candidateNotFound":
    case "candidateBeingCreated":
      return t("unauthorized");
  }
}
