import "server-only";

import { revalidatePath } from "next/cache";

import type { Job } from "@harly/db";

import { getWorkspaceContext } from "@/features/workspaces/context";
import { isUnrestrictedScope } from "@/features/search/scope";
import {
  getRolePolicy,
  requireJobPermission,
} from "@/features/workspaces/permissions-server";

import { departmentKey } from "./department";
import {
  changeJobStatus,
  restoreTrashedJob,
  trashJobSafely,
  type JobLifecycleSource,
  type JobStatusFailureCode,
  type RestoreJobResult,
  type TrashJobResult,
} from "./lifecycle";
import type { JobClosedReason } from "./lifecycle-constants";
import type { JobStatus } from "./validation";
import { operationPermission } from "@/features/workspaces/operation-permissions";

/**
 * Permission-checked entry points to the job lifecycle for people (the
 * dashboard actions and the MCP tools). They resolve the signed-in actor,
 * enforce `jobs:publish` / `jobs:edit` / `jobs:delete` with job scope, call
 * the lifecycle service and refresh the pages a change affects.
 */

export function revalidateJobSurfaces(workspaceSlug: string, job: Pick<Job, "id" | "slug">) {
  const boardBase = `/board/${workspaceSlug}`;
  revalidatePath("/dashboard/jobs");
  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/jobs/${job.id}`);
  revalidatePath(boardBase);
  revalidatePath(`${boardBase}/jobs/${job.slug}`);
  revalidatePath("/sitemap.xml");
}

export type ActorStatusResult =
  | { ok: false; code: JobStatusFailureCode }
  | { ok: true; job: Job; changed: boolean; workspaceSlug: string };

/** Publishing is its own permission: approve is not publish, edit is not publish. */
export async function changeJobStatusForActor(input: {
  jobId: string;
  status: JobStatus;
  closedReason?: JobClosedReason;
  source: JobLifecycleSource;
}): Promise<ActorStatusResult> {
  const context = await requireJobPermission(
    operationPermission(
      input.status === "open"
        ? "job.publish"
        : input.status === "closed"
          ? "job.close"
          : "job.update",
    ),
    input.jobId,
  );
  const result = await changeJobStatus({
    workspaceId: context.organization.id,
    jobId: input.jobId,
    status: input.status,
    closedReason: input.closedReason,
    actor: { userId: context.user.id, email: context.user.email },
    source: input.source,
  });
  if (!result.ok) return result;
  if (result.changed) revalidateJobSurfaces(context.organization.slug, result.job);
  return {
    ok: true,
    job: result.job,
    changed: result.changed,
    workspaceSlug: context.organization.slug,
  };
}

export async function trashJobForActor(
  jobId: string,
  source: JobLifecycleSource,
): Promise<TrashJobResult> {
  const context = await requireJobPermission(operationPermission("job.delete"), jobId);
  const result = await trashJobSafely({
    workspaceId: context.organization.id,
    jobId,
    actor: { userId: context.user.id, email: context.user.email },
    source,
  });
  if (result.ok) revalidateJobSurfaces(context.organization.slug, result.job);
  return result;
}

export async function restoreJobForActor(
  jobId: string,
  source: JobLifecycleSource,
): Promise<RestoreJobResult> {
  const context = await requireJobPermission("jobs:delete", jobId, { trashed: true });
  const result = await restoreTrashedJob({
    workspaceId: context.organization.id,
    jobId,
    actor: { userId: context.user.id, email: context.user.email },
    source,
  });
  if (result.ok) revalidateJobSurfaces(context.organization.slug, result.job);
  return result;
}

export type JobCreateScopeResult =
  | { ok: true }
  | { ok: false; code: "createScopeRegions" | "createScopeDepartment"; departments?: string[] };

/**
 * A role limited to regions or departments could otherwise create a job it
 * cannot see afterwards. Regions cannot be assigned at creation, so a
 * region-limited role cannot create; a department-limited role must pick one
 * of its own departments.
 */
export async function checkJobCreateScope(
  department: string | null | undefined,
): Promise<JobCreateScopeResult> {
  const context = await getWorkspaceContext();
  const policy = await getRolePolicy(context.organization.id, context.roleKey);
  if (isUnrestrictedScope(policy.scope)) return { ok: true };
  if (policy.scope.regions.length > 0) {
    return { ok: false, code: "createScopeRegions" };
  }
  if (policy.scope.departments.length > 0) {
    const wanted = departmentKey(department);
    const allowed = policy.scope.departments.some(
      (name) => departmentKey(name) === wanted,
    );
    if (!allowed) {
      return {
        ok: false,
        code: "createScopeDepartment",
        departments: policy.scope.departments,
      };
    }
  }
  return { ok: true };
}
