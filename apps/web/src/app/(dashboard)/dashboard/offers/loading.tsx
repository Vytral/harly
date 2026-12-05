import { Skeleton } from "@/components/ui/skeleton";

export default function OffersLoading() {
  return (
    <div aria-busy="true" className="space-y-5">
      <Skeleton className="h-9 w-40" />
      <Skeleton className="h-8 w-full max-w-xl rounded-full" />
      <Skeleton className="h-64 w-full rounded-[var(--radius-card)]" />
    </div>
  );
}
