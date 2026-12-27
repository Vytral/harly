import { Skeleton } from "@/components/ui/skeleton";
import { SlowLoading } from "@/components/dashboard/SlowLoading";

/** Mirrors the job overview: header, stat tiles, main column and the side column. */
export default function JobOverviewLoading() {
  return (
    <>
      <SlowLoading />
      <div aria-busy="true" className="space-y-5">
        <div className="space-y-3">
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-9 w-80 max-w-full" />
        </div>
        <Skeleton className="h-28 w-full rounded-[var(--radius-card)]" />
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="space-y-5">
            <Skeleton className="h-56 w-full rounded-[var(--radius-card)]" />
            <Skeleton className="h-40 w-full rounded-[var(--radius-card)]" />
          </div>
          <div className="space-y-5">
            <Skeleton className="h-48 w-full rounded-[var(--radius-card)]" />
            <Skeleton className="h-32 w-full rounded-[var(--radius-card)]" />
          </div>
        </div>
      </div>
    </>
  );
}
