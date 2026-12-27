import { SlowLoading } from "@/components/dashboard/SlowLoading";
import { SkeletonRegion } from "@/components/skeletons";
import { Skeleton } from "@/components/ui/skeleton";

export default function OffersLoading() {
  return (
    <>
      <SlowLoading />
      <SkeletonRegion className="space-y-5">
        <Skeleton className="h-9 w-32" />
        <div className="flex gap-1.5 overflow-hidden pb-1">
          {Array.from({ length: 7 }, (_, index) => (
            <Skeleton key={index} className="h-8 w-24 shrink-0 rounded-full" />
          ))}
        </div>
        <div className="flex gap-2">
          <Skeleton className="h-9 w-44" />
          <Skeleton className="h-9 w-44" />
        </div>
        <div className="divide-y divide-hairline rounded-[var(--radius-card)] bg-card shadow-[var(--shadow-card)]">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="flex items-center gap-3 px-4 py-3.5">
              <Skeleton className="size-9 shrink-0 rounded-full" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-48 max-w-full" />
                <Skeleton className="h-3 w-32 max-w-full" />
              </div>
              <Skeleton className="h-5 w-20 rounded-full" />
            </div>
          ))}
        </div>
      </SkeletonRegion>
    </>
  );
}
