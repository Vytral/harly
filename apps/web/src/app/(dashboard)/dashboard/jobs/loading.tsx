import { DirectoryTabsSkeleton, PageTitleRowSkeleton, SkeletonRegion } from "@/components/skeletons";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Column widths mirror JobsTable; the secondary columns drop at the same breakpoints. */
const COLUMNS = [
  { width: "w-20", pill: true },
  { width: "w-10", align: "end" },
  { width: "w-10", align: "end" },
  { width: "w-10", align: "end", hide: "hidden lg:flex" },
  { width: "w-12", align: "end", hide: "hidden lg:flex" },
  { width: "w-24", hide: "hidden lg:flex" },
  { width: "w-16", hide: "hidden xl:flex" },
] as const;

/** Mirrors jobs/page.tsx: title + Create job, view tabs, status tiles, JobsTable card. */
export default function DashboardJobsLoading() {
  return (
    <SkeletonRegion className="space-y-5">
      <div className="space-y-4">
        <PageTitleRowSkeleton titleWidth="w-16" actionWidths={["w-32"]} />
        <DirectoryTabsSkeleton widths={["w-20", "w-16"]} />
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="flex min-w-0 flex-col gap-1 rounded-[var(--radius-card)] bg-card px-4 py-3.5 shadow-[var(--shadow-card)]"
          >
            <Skeleton className="h-5 w-16 rounded-full" />
            <Skeleton className="my-1 h-7 w-12" />
            <Skeleton className="h-3 w-24" />
          </div>
        ))}
      </div>

      <Card className="gap-0 overflow-hidden py-0">
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          <Skeleton className="h-8 w-full rounded-full sm:w-64" />
          {["w-36", "w-28", "w-36"].map((width, i) => (
            <Skeleton key={i} className={cn("h-8 rounded-full", width)} />
          ))}
        </div>
        <div className="flex min-h-11 items-center justify-between border-t border-hairline px-4 py-2.5">
          <Skeleton className="h-3.5 w-16" />
          <Skeleton className="h-8 w-40 rounded-full" />
        </div>
        <div className="flex h-10 items-center gap-4 bg-card-inset px-5">
          <Skeleton className="h-3 w-16" />
        </div>
        {Array.from({ length: 7 }).map((_, row) => (
          <div key={row} className="flex h-16 items-center gap-4 border-t border-hairline px-5">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-48 max-w-full" />
              <Skeleton className="h-3 w-64 max-w-full" />
            </div>
            {COLUMNS.map((column, i) => (
              <div
                key={i}
                className={cn(
                  "flex shrink-0 px-0",
                  column.width,
                  "align" in column && column.align === "end" && "justify-end",
                  "hide" in column ? column.hide : "max-sm:hidden",
                )}
              >
                <Skeleton className={cn("h-3 w-full", "pill" in column && "h-6 rounded-full")} />
              </div>
            ))}
            <Skeleton className="size-8 shrink-0 rounded-full" />
          </div>
        ))}
      </Card>
    </SkeletonRegion>
  );
}
