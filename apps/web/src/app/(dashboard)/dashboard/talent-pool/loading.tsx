import { DirectoryCardSkeleton, SkeletonRegion } from "@/components/skeletons";
import { SlowLoading } from "@/components/dashboard/SlowLoading";

/** Mirrors talent-pool/PoolView: one directory card (filter bar, total, table). The shell draws the title. */
export default function TalentPoolLoading() {
  return (
    <>
      <SlowLoading />
      <SkeletonRegion className="space-y-6">
        <DirectoryCardSkeleton
          chips={["w-28"]}
          columns={[
            { width: "w-40" },
            { width: "w-16" },
            { width: "w-20", pill: true },
            { width: "w-20" },
          ]}
        />
      </SkeletonRegion>
    </>
  );
}
