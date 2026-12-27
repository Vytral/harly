import { listWorkspaceMembers } from "@/features/jobs/hiring-team-data";

import type { SchedulingContext } from "./access";
import { InterviewTypesCard } from "./InterviewTypesCard";
import { bookingRulesSchema } from "./rules";
import { listTemplates, templateUsage } from "./templates";

/** Loads the settings card. The caller has checked `interviews:manage`; the services check again. */
export async function InterviewTypesSettings({ ctx }: { ctx: SchedulingContext }) {
  const [templates, usage, members] = await Promise.all([
    listTemplates(ctx),
    templateUsage(ctx),
    listWorkspaceMembers(),
  ]);
  return (
    <InterviewTypesCard
      types={templates.map((template) => {
        const rules = bookingRulesSchema.safeParse(template.rules);
        return {
          id: template.id,
          name: template.name,
          rules: rules.success ? rules.data : null,
          jobs: usage[template.id]?.jobs ?? 0,
          stages: usage[template.id]?.stages ?? 0,
        };
      })}
      members={members.map((member) => ({ userId: member.userId, name: member.name }))}
    />
  );
}
