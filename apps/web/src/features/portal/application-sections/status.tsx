import { PortalStageProgress } from "@/features/portal/PortalStageProgress";

import { definePortalSection } from "./slot";

export const statusSection = definePortalSection({
  id: "status",
  region: "status",
  order: 10,
  Component: ({ context: { progress, status } }) => (
    /* Where it stands: one status card with the plain-language summary. */
    <section aria-labelledby="status-title" className="rounded-2xl border border-hairline bg-card p-5 sm:p-6">
      <h2 id="status-title" className="text-heading font-semibold text-near-ink">
        {progress.headline}
      </h2>
      <p className="mt-1 max-w-2xl text-body text-soft-ink">{progress.body}</p>
      <PortalStageProgress
        steps={progress.steps}
        currentIndex={progress.currentIndex}
        status={status}
        className="mt-5"
      />
    </section>
  ),
});
