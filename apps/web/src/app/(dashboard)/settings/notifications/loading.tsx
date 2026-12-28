import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { SlowLoading } from "@/components/dashboard/SlowLoading";

export default function Loading() {
  return (
    <div className="space-y-6">
      <SlowLoading />
      <Card className="space-y-3 p-6">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-24 w-full" />
      </Card>
    </div>
  );
}
