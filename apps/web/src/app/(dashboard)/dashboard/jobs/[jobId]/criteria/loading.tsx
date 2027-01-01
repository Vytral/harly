import { SlowLoading } from "@/components/dashboard/SlowLoading";
import { Skeleton } from "@/components/ui/skeleton";

export default function CriteriaLoading() {
  return (
    <>
      <SlowLoading />
      <div aria-busy="true" className="mx-auto w-full max-w-4xl space-y-3">
        <Skeleton className="h-9 w-64 max-w-full" />
        {[0, 1, 2, 3].map((row) => (
          <Skeleton key={row} className="h-20 w-full rounded-[var(--radius-card)]" />
        ))}
      </div>
    </>
  );
}
