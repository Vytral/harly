import { InboxSkeleton } from "@/components/skeletons";
import { SlowLoading } from "@/components/dashboard/SlowLoading";

/**
 * replies/page.tsx redirects to /dashboard/inbox?filter=replies, so the shell
 * that the user lands on is the inbox. Mirror that, not a separate list.
 */
export default function RepliesLoading() {
  return (
    <>
      <SlowLoading />
      <InboxSkeleton />
    </>
  );
}
