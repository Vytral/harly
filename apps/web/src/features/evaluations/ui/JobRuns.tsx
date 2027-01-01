import { listRuns } from "@/features/evaluations/runs";
import { can } from "@/features/workspaces/permissions-server";

import { RunCard } from "./RunCard";

/** The job page's re-evaluation card; nothing for someone who could only look at an empty one. */
export async function JobRuns({
  jobId,
  canEdit,
  applications,
}: {
  jobId: string;
  canEdit: boolean;
  applications: number;
}) {
  const [result, canRate] = await Promise.all([listRuns(jobId), can("collab:write")]);
  if (!result.ok || (result.runs.length === 0 && !(canEdit && applications > 0))) return null;
  return <RunCard jobId={jobId} runs={result.runs} canEdit={canEdit} canRate={canRate} />;
}
