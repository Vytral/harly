import { CardListSkeleton, PageHeaderSkeleton, SkeletonRegion } from "@/components/skeletons";

/**
 * Neutral boundary for every /dashboard/* section that has no loading state
 * of its own: a page header and a card, never the Home layout (Home has its
 * own boundary in the (home) route group).
 */
export default function DashboardSectionLoading() {
  return (
    <SkeletonRegion className="space-y-5">
      <PageHeaderSkeleton hasEyebrow={false} hasDescription={false} />
      <CardListSkeleton />
    </SkeletonRegion>
  );
}
