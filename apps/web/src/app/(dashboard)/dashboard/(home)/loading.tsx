import { DashboardSkeleton } from "@/components/skeletons";
import { SlowLoading } from "@/components/dashboard/SlowLoading";

export default function HomeLoading() {
  return (
    <>
      <SlowLoading />
      <DashboardSkeleton />
    </>
  );
}
