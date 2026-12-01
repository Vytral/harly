import type { ReactNode } from "react";
import type { Route } from "next";
import { getTranslations } from "next-intl/server";
import { isDemoMode } from "@harly/config";
import { CalendarClock, ClipboardCheck, SquareCheck } from "lucide-react";

import { CandidatesNeedingReview } from "@/components/dashboard/widgets/CandidatesNeedingReview";
import { FirstRunWelcome } from "@/components/dashboard/widgets/FirstRunWelcome";
import { HiringPerformance } from "@/components/dashboard/widgets/HiringPerformance";
import { HomeGreeting } from "@/components/dashboard/widgets/HomeGreeting";
import { InboxCard } from "@/components/dashboard/widgets/InboxCard";
import { IntegrationAttentionCard } from "@/components/dashboard/widgets/IntegrationAttentionCard";
import { JobsAtRisk } from "@/components/dashboard/widgets/JobsAtRisk";
import { MyTasksCard } from "@/components/dashboard/widgets/MyTasksCard";
import { NoMovementCard } from "@/components/dashboard/widgets/NoMovementCard";
import { OffersOutCard } from "@/components/dashboard/widgets/OffersOutCard";
import { PipelineOverviewCard } from "@/components/dashboard/widgets/PipelineOverviewCard";
import { SetupChecklistCard } from "@/components/dashboard/widgets/SetupChecklistCard";
import { TodayInterviews } from "@/components/dashboard/widgets/TodayInterviews";
import { CollapsedTile, TileLink } from "@/components/dashboard/widgets/primitives";
import {
  getDashboardWidgetAccess,
  getFeedbackOwed,
  getHiringPerformance,
  getInbox,
  getInterviewsToSchedule,
  getJobsAtRisk,
  getMyDashboardTasks,
  getNoMovementApplications,
  getOffersOut,
  getPipelineOverview,
  getResumeReviews,
  getTodayInterviews,
} from "@/features/dashboard/widgets";
import { getSetupChecklist } from "@/features/dashboard/setup-checklist";
import { setupReadsFor, showFirstRunWelcome } from "@/features/onboarding/checklist-model";
import { REVIEW_QUEUE_HREF } from "@/features/review/rules";
import { SampleDataBanner } from "@/features/sample-data/SampleDataBanner";
import { getSampleDataStatus } from "@/features/sample-data/service";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

/**
 * Home: the recruiter's cockpit, answering "what do I need to do next".
 *
 * A greeting with a one-line summary, then two columns from 1100 px (one
 * below). The wider left column is the work waiting on me, most blocking
 * first: approvals, feedback I owe, resumes to review, applications past
 * their SLA, my tasks, then the pipeline of one job. The right column is the
 * day and its risks: interviews (still ahead today, ended without an outcome,
 * to schedule), offers out with candidates, jobs at risk and hiring
 * performance.
 *
 * Each record appears once. A section with nothing in it is hidden; the three
 * a recruiter always has (reviews, interviews, tasks) fold into one line
 * instead so the page still says "nothing waiting". Every count is a real
 * total from the query behind the section.
 */
export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ job?: string }>;
}) {
  const t = await getTranslations("shell.homePage");
  const { job } = await searchParams;
  const { user, organization, role } = await getWorkspaceContext();
  const canManageSetup = role === "owner" || role === "admin";
  const firstName = (user.name ?? "").trim().split(/\s+/)[0] || "";
  // The public demo is pre-configured and its settings are locked, so the
  // setup checklist would only send visitors to screens they cannot change.
  const demo = isDemoMode();
  const setupReads = setupReadsFor({ demo, canManage: canManageSetup });

  // A section is rendered only when the caller holds its permission. Each data
  // function also gates itself and returns nothing for a caller without access;
  // the ones with no empty form are not requested at all.
  const access = await getDashboardWidgetAccess();
  const [
    inbox,
    feedback,
    review,
    noMovement,
    myTasks,
    interviews,
    scheduling,
    offersOut,
    riskJobs,
    pipeline,
    performance,
    setup,
    sampleStatus,
  ] = await Promise.all([
    getInbox(),
    getFeedbackOwed(),
    getResumeReviews(),
    access.noMovement ? getNoMovementApplications() : null,
    getMyDashboardTasks(),
    getTodayInterviews(),
    access.scheduling ? getInterviewsToSchedule() : null,
    access.offers ? getOffersOut() : null,
    access.jobsAtRisk ? getJobsAtRisk() : [],
    getPipelineOverview(job),
    access.performance ? getHiringPerformance() : null,
    setupReads.checklist ? getSetupChecklist() : null,
    setupReads.sampleStatus ? getSampleDataStatus(organization.id) : null,
  ]);
  const sampleDataActive = setup?.sampleDataActive ?? sampleStatus?.active ?? false;
  const firstRun = !!setup && showFirstRunWelcome({
    visible: setup.visible,
    sampleDataActive,
    hasJobOrApplication: setup.items.some(
      (item) => (item.key === "create_job" || item.key === "pipeline_candidates") && item.done,
    ),
  });
  const aiConfigured = !!setup?.items.find((item) => item.key === "connect_ai")?.done;

  const summary = [
    inbox.total > 0 ? t("approvalCount", { count: inbox.total }) : null,
    feedback.total > 0 ? t("feedbackCount", { count: feedback.total }) : null,
    review.total > 0 ? t("resumeCount", { count: review.total }) : null,
    interviews.upcoming.total > 0 ? t("interviewsAheadCount", { count: interviews.upcoming.total }) : null,
  ].filter(Boolean).join(" · ");

  const interviewWork =
    interviews.upcoming.total + interviews.unclosed.total + (scheduling?.total ?? 0);
  const calendarHref = (
    interviews.date ? `/dashboard/calendars?date=${interviews.date}` : "/dashboard/calendars"
  ) as Route;

  // Below 1100 px both columns stack into one list, ordered by urgency:
  // today's interviews come right after the decisions and feedback waiting on me.
  const NARROW_ORDER = {
    approvals: "max-[1099px]:order-1",
    feedback: "max-[1099px]:order-2",
    interviews: "max-[1099px]:order-3",
    review: "max-[1099px]:order-4",
    offers: "max-[1099px]:order-5",
    stalled: "max-[1099px]:order-6",
    tasks: "max-[1099px]:order-7",
    risk: "max-[1099px]:order-8",
    pipeline: "max-[1099px]:order-9",
    performance: "max-[1099px]:order-10",
  } as const;
  const slot = (key: keyof typeof NARROW_ORDER, node: ReactNode) =>
    node ? (
      <div key={key} className={cn("min-w-0", NARROW_ORDER[key])}>
        {node}
      </div>
    ) : null;

  const work = [
    slot("approvals", access.approvals && inbox.total > 0 ? <InboxCard inbox={inbox} /> : null),
    slot("feedback", access.reviewCandidates && feedback.total > 0 ? (
      <CandidatesNeedingReview section="feedback" review={feedback} />
    ) : null),
    slot("review", access.reviewCandidates ? (
      review.total > 0 ? (
        <CandidatesNeedingReview section="review" review={review} />
      ) : (
        <CollapsedTile
          icon={ClipboardCheck}
          title={t("reviewTitle")}
          summary={t("noReviews")}
          action={<TileLink href={REVIEW_QUEUE_HREF as Route}>{t("openQueue")}</TileLink>}
        />
      )
    ) : null),
    slot("stalled", noMovement && noMovement.total > 0 ? <NoMovementCard data={noMovement} /> : null),
    slot("tasks", access.tasks ? (
      myTasks.total > 0 ? (
        <MyTasksCard tasks={myTasks} />
      ) : (
        <CollapsedTile
          icon={SquareCheck}
          title={t("tasksTitle")}
          summary={t("noTasks")}
          action={<TileLink href={"/dashboard/tasks" as Route}>{t("openTasks")}</TileLink>}
        />
      )
    ) : null),
    slot("pipeline", access.pipeline ? <PipelineOverviewCard data={pipeline} /> : null),
  ].filter(Boolean);

  const context = [
    slot("interviews", access.todayInterviews ? (
      interviewWork > 0 ? (
        <TodayInterviews interviews={interviews} scheduling={scheduling} />
      ) : (
        <CollapsedTile
          icon={CalendarClock}
          title={t("interviewsTitle")}
          summary={t("noInterviews")}
          action={<TileLink href={calendarHref}>{t("openCalendar")}</TileLink>}
        />
      )
    ) : null),
    slot("offers", offersOut && offersOut.total > 0 ? <OffersOutCard offers={offersOut} /> : null),
    slot("risk", riskJobs.length > 0 ? <JobsAtRisk jobs={riskJobs} /> : null),
    slot("performance", performance ? <HiringPerformance data={performance} /> : null),
  ].filter(Boolean);

  return (
    <div className="w-full pb-6">
      <HomeGreeting
        name={firstName}
        hour={new Date().getHours()}
        subline={
          firstRun
            ? t("firstRun")
            : summary ? t("summary", { summary }) : t("nothingPending")
        }
      />

      {/* Quiet notice while sample records exist; anyone on the team may see it. */}
      {sampleDataActive ? (
        <div className="mt-5">
          <SampleDataBanner canManage={canManageSetup} />
        </div>
      ) : null}

      {firstRun && setup ? (
        <FirstRunWelcome checklist={setup} aiConfigured={aiConfigured} />
      ) : null}

      {/* Collapsed by default; hidden when dismissed or nothing is left to do. */}
      {setup && setup.showCard ? (
        <div className="mt-5">
          <SetupChecklistCard checklist={setup} />
        </div>
      ) : null}

      <IntegrationAttentionCard />

      <div className="mt-5 flex flex-col gap-4 min-[1100px]:grid min-[1100px]:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] min-[1100px]:items-start">
        {work.length > 0 ? (
          <div className="stagger-in contents min-[1100px]:flex min-[1100px]:min-w-0 min-[1100px]:flex-col min-[1100px]:gap-4">
            {work}
          </div>
        ) : null}
        {context.length > 0 ? (
          <div className="stagger-in contents min-[1100px]:flex min-[1100px]:min-w-0 min-[1100px]:flex-col min-[1100px]:gap-4">
            {context}
          </div>
        ) : null}
      </div>
    </div>
  );
}
