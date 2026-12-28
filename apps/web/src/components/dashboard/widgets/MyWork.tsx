import { Suspense } from "react";
import { getTranslations } from "next-intl/server";

import { getNoMovementApplications } from "@/features/dashboard/widgets";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { getWork } from "@/features/work/counts";

import { ForYouTodayCard } from "./ForYouTodayCard";
import { NoMovementCard } from "./NoMovementCard";
import { tileClass } from "./primitives";

export function MyWorkSkeleton() {
  return <div aria-hidden className={`${tileClass} h-44 animate-pulse motion-reduce:animate-none`} />;
}

type StalledList = Promise<Awaited<ReturnType<typeof getNoMovementApplications>> | null>;

/** The people behind the "stalled" row. A failure here only hides the list. */
async function Stalled({ total, list }: { total: number; list: StalledList }) {
  const data = await list;
  if (!data) return null;
  // The row counts people, so one person is listed once.
  const items = [...new Map(data.items.map((item) => [item.candidateId, item])).values()];
  return <NoMovementCard data={{ total, items }} />;
}

export async function MyWork() {
  // Read beside the counts, not after them: it is the slowest of the two.
  const list: StalledList = getNoMovementApplications().catch(() => null);
  const work = await getWork(await resolveSearchActor()).catch(() => null);
  if (!work?.available) return null;
  const stalled = work.rows.find((row) => row.kind === "stalled");
  const t = await getTranslations("shell.work");
  return (
    <>
      <ForYouTodayCard work={work} />
      {stalled ? (
        <details className="group">
          <summary className="cursor-pointer rounded-[var(--radius-md)] px-2 py-1 text-[13px] font-medium text-soft-ink hover:text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
            {t("stalledList")}
          </summary>
          <div className="pt-2">
            <Suspense fallback={<MyWorkSkeleton />}>
              <Stalled total={stalled.count} list={list} />
            </Suspense>
          </div>
        </details>
      ) : null}
    </>
  );
}
