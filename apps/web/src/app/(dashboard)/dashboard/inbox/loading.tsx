import { InboxSkeleton } from "@/components/skeletons";
import { SlowLoading } from "@/components/dashboard/SlowLoading";

/** Mirrors features/mailbox/RecruitingInbox: command bar, people, thread, side pane. */
export default function InboxLoading() {
  return (
    <>
      <SlowLoading />
      <InboxSkeleton />
    </>
  );
}
