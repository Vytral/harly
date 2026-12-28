"use server";

import { getTranslations } from "@/i18n/server";
import { revalidatePath } from "next/cache";

import { revalidatePublicBoard } from "@/lib/public-urls";
import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  discardCareerPageDraft,
  publishCareerPage,
  saveCareerPageDraft,
  type CareerPageState,
  type CareerPageWriteResult,
} from "@/features/career-page/draft";
import { createCareerPreviewPath } from "@/features/career-page/preview";
import { createLogger } from "@/lib/logger";

const log = createLogger("career-page");

export type CareerPageActionResult =
  | ({ success: true } & CareerPageState)
  | ({ success: false; conflict: true; changedBy: string | null; changedAt: string | null } & CareerPageState)
  | { success: false; conflict?: false; error: string };

async function run(
  name: string,
  write: () => Promise<CareerPageWriteResult>,
): Promise<CareerPageActionResult> {
  const t = await getTranslations("server.careerPage.actions");
  let result: CareerPageWriteResult;
  try {
    result = await write();
  } catch (error) {
    log.error(error, `${name} failed`);
    return { success: false, error: t("saveFailed") };
  }
  if (result.status === "forbidden") return { success: false, error: t("noPermission") };
  if (result.status === "demo") return { success: false, error: t("demoDisabled") };
  if (result.status === "invalid") return { success: false, error: t("invalidFields") };
  revalidatePath("/dashboard/career-page");
  const { status, ...rest } = result;
  return status === "conflict"
    ? { success: false, conflict: true, ...(rest as Omit<Extract<CareerPageWriteResult, { status: "conflict" }>, "status">) }
    : { success: true, ...(rest as CareerPageState) };
}

/** Stores the builder's draft. The public page does not change. */
export async function saveCareerPageDraftAction(
  rawConfig: unknown,
  version: string,
): Promise<CareerPageActionResult> {
  return run("saveCareerPageDraftAction", () => saveCareerPageDraft(rawConfig, version));
}

/** Makes the builder's page live and revalidates the public board. */
export async function publishCareerPageAction(
  rawConfig: unknown,
  version: string,
): Promise<CareerPageActionResult> {
  const result = await run("publishCareerPageAction", () => publishCareerPage(rawConfig, version));
  if (result.success) {
    const { organization } = await getWorkspaceContext();
    revalidatePublicBoard(organization.slug);
  }
  return result;
}

export async function discardCareerPageDraftAction(version: string): Promise<CareerPageActionResult> {
  return run("discardCareerPageDraftAction", () => discardCareerPageDraft(version));
}

export async function createCareerPreviewLinkAction(): Promise<
  { success: true; path: string } | { success: false; error: string }
> {
  const t = await getTranslations("server.careerPage.actions");
  try {
    const path = await createCareerPreviewPath();
    return path ? { success: true, path } : { success: false, error: t("noDraft") };
  } catch (error) {
    log.error(error, "createCareerPreviewLinkAction failed");
    return { success: false, error: t("previewFailed") };
  }
}
