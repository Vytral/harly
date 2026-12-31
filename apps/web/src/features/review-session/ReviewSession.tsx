"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { useLocale, useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight, Keyboard, Link2, MoreHorizontal, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { classifyActionError } from "@/components/ui/use-safe-action";
import {
  ariaKeys,
  Kbd,
  openShortcutsHelp,
  ShortcutsDialog,
  useShortcut,
  type ShortcutId,
} from "@/components/dashboard/shortcuts";
import { displayKey, shortcutKeys } from "@/components/dashboard/shortcuts/catalog";
import { ScheduleLauncher } from "@/features/scheduling/ScheduleLauncher";
import { FollowUpDialog } from "@/features/candidates/FollowUpDialog";
import { BulkFeedbackDialog } from "@/features/feedback/BulkFeedbackDialog";
import { useCopyReviewLink } from "@/features/feedback/ShareReviewButton";
import { MAX_BULK_FEEDBACK } from "@/features/feedback/shared";
import type { ScorecardFormHandle, ScorecardRating } from "@/features/evaluations/ui/ScorecardForm";
import { stageLabel } from "@/features/pipeline/stage-label";
import { BUILT_IN_REJECTION_TEMPLATE } from "@/features/rejection-reasons/shared";
import { formatRelative } from "@/lib/date";
import { cn } from "@/lib/utils";

import { decideReviewAction, startReviewAction, undoReviewAction } from "./actions";
import { EmailChoice, RejectionNoticeText } from "./EmailChoice";
import { MovePanel, RejectPanel } from "./ReviewPanels";
import { ReviewApplication, ReviewResume } from "./ReviewMaterial";
import { ReviewScorecard } from "./ReviewScorecard";
import { ReviewSummary } from "./ReviewSummary";
import {
  movedSinceSeen,
  newSession,
  restoreSession,
  sessionReducer,
  sessionSummary,
  storeSession,
  moveEmailChoice,
  type Decided,
  type Outcome,
  type SessionAction,
  type SessionState,
} from "./session-state";
import {
  reviewSessionHref,
  type ReviewCard,
  type ReviewDecision,
  type ReviewSessionData,
  type ReviewSource,
} from "./shared";
import { useReviewCards } from "./use-review-cards";
import { useViewerTimeZone } from "@/lib/date-hydration";

/** Keys pressed this soon after a new person appears are meant for the last one. */
const ARM_DELAY_MS = 400;

type Tab = "resume" | "application" | "scorecard";
type Panel = { kind: "reject" | "move"; applicationId: string };

function returnHref(source: ReviewSource): string {
  switch (source.kind) {
    case "queue":
      return "/dashboard/candidates?queue=review";
    case "stage":
      return `/dashboard/pipeline?job=${source.jobId}`;
    case "today":
      return "/dashboard";
    case "ids":
      return "/dashboard/candidates";
    case "filter":
      return `/dashboard/candidates?${source.search}`;
  }
}

/**
 * Clear a list of people without leaving the screen. The list is fixed when the
 * session starts; every decision carries the state shown, so nobody is decided
 * twice and nobody else is decided by mistake.
 */
export function ReviewSession({ source }: { source: ReviewSource }) {
  const t = useTranslations("features.reviewSession");
  const router = useRouter();
  const sourceHref = reviewSessionHref(source);
  const storageKey = `harly:review:${sourceHref}`;
  const [data, setData] = useState<ReviewSessionData | null>(null);
  const [session, setSession] = useState<SessionState | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const exit = useCallback(() => router.push(returnHref(source) as Route), [router, source]);

  useEffect(() => {
    let cancelled = false;
    startReviewAction(source)
      .then((started) => {
        if (cancelled) return;
        const resumed = new URLSearchParams(window.location.search).has("i")
          ? restoreSession(sessionStorage.getItem(storageKey), started)
          : null;
        setData(started);
        setSession(
          resumed ??
            newSession(started.items, started.rejection?.defaultTemplateId ?? BUILT_IN_REJECTION_TEMPLATE),
        );
      })
      .catch((error) => {
        console.error(error);
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // The source is fixed for the life of this screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey, attempt]);

  // Ids only, so a reload keeps the same list and position.
  useEffect(() => {
    if (!data || !session) return;
    sessionStorage.setItem(storageKey, storeSession(data, session));
    const url = new URL(window.location.href);
    url.searchParams.set("i", String(session.index));
    window.history.replaceState(window.history.state, "", url);
  }, [data, session, storageKey]);

  const dispatch = useCallback(
    (action: SessionAction) => setSession((current) => (current ? sessionReducer(current, action) : current)),
    [],
  );

  if (failed) {
    return (
      <Centered>
        <h1 className="sr-only">{t("title")}</h1>
        <p className="text-sm text-near-ink">{t("loadFailed")}</p>
        <div className="flex justify-center gap-2">
          <Button
            variant="outline"
            onClick={() => {
              setFailed(false);
              setAttempt((value) => value + 1);
            }}
          >
            {t("retry")}
          </Button>
          <Button onClick={exit}>{t("exit")}</Button>
        </div>
      </Centered>
    );
  }
  if (!data || !session) {
    return (
      <>
        <h1 className="sr-only">{t("title")}</h1>
        <SessionSkeleton label={t("loading")} />
      </>
    );
  }
  if (session.items.length === 0) {
    return (
      <Centered>
        <h1 className="sr-only">{t("title")}</h1>
        <p className="text-sm text-near-ink">{t("empty")}</p>
        <Button onClick={exit}>{t("exit")}</Button>
      </Centered>
    );
  }
  return (
    <ActiveSession data={data} session={session} dispatch={dispatch} onExit={exit} storageKey={storageKey} />
  );
}

function ActiveSession({
  data,
  session,
  dispatch,
  onExit,
  storageKey,
}: {
  data: ReviewSessionData;
  session: SessionState;
  dispatch: (action: SessionAction) => void;
  onExit: () => void;
  storageKey: string;
}) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.reviewSession");
  const tStages = useTranslations("labels.pipeline.stages");
  const tStatus = useTranslations("features.reviewSession.status");
  const locale = useLocale();
  const tFeedback = useTranslations("features.feedback.selection");
  const copyReviewLink = useCopyReviewLink();
  const [asking, setAsking] = useState<string[] | null>(null);

  const item = session.items[session.index] ?? null;
  const done = item === null;
  const total = session.items.length;
  const ahead = session.items.slice(session.index + 1, session.index + 3).map((next) => next.applicationId);
  const { entry, load, forget } = useReviewCards(item?.applicationId ?? null, ahead);
  const card = entry.status === "ready" ? entry.card : null;
  const moved = item && card ? movedSinceSeen(item, card) : false;
  const last = session.last;

  const [tab, setTab] = useState<Tab>("application");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [notice, setNotice] = useState<{ text: string; discard?: boolean } | null>(null);
  const [live, setLive] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [draftVersion, setDraftVersion] = useState(0);
  const [scoring, setScoring] = useState(false);
  const [followUp, setFollowUp] = useState(false);
  const [scheduling, setScheduling] = useState<string | null>(null);
  const inFlight = useRef(false);
  const readyAt = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const scorecard = useRef<ScorecardFormHandle>(null);
  const announcement = useRef<string | null>(null);

  const shownId = card?.applicationId ?? null;
  const open = panel && card && panel.applicationId === card.applicationId && !moved ? panel.kind : null;
  const decidable = Boolean(card && card.status === "active" && !moved && !busy);

  useEffect(() => {
    if (!shownId || !card) return;
    readyAt.current = performance.now() + ARM_DELAY_MS;
    heading.current?.focus({ preventScroll: true });
    const now = t("announce.now", { name: card.name, current: session.index + 1, total });
    setLive(announcement.current ? `${announcement.current} ${now}` : now);
    announcement.current = null;
    // Once per person: a background refresh of the same card changes nothing here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownId]);

  useEffect(() => {
    if (!done) return;
    sessionStorage.removeItem(storageKey);
  }, [done, storageKey]);

  /** False, with the reason on screen, while a scorecard would be lost. */
  const maySwitch = useCallback(() => {
    if (!dirty) return true;
    setNotice({ text: t("notice.unsaved"), discard: true });
    return false;
  }, [dirty, t]);

  const leave = (outcome: Outcome) => {
    if (inFlight.current || !maySwitch()) return;
    setNotice(null);
    setPanel(null);
    dispatch({ type: "leave", outcome });
  };
  const back = () => {
    if (inFlight.current || session.index === 0 || !maySwitch()) return;
    setNotice(null);
    setPanel(null);
    dispatch({ type: "back" });
  };

  function describe(kind: ReviewDecision["kind"], name: string, result: Decided) {
    const parts = [
      kind === "reject"
        ? t("pill.rejected", { name })
        : t("pill.moved", { name, stage: stageLabel(result.stageName, tStages) }),
    ];
    if (result.sendAt) {
      const due = new Date(result.sendAt);
      const sameDay = due.toDateString() === new Date().toDateString();
      parts.push(
        t("pill.sendsAt", {
          time: new Intl.DateTimeFormat(locale, { timeZone: viewerZone,
            ...(sameDay ? {} : { month: "short", day: "numeric" }),
            hour: "numeric",
            minute: "2-digit",
          }).format(due),
        }),
      );
    } else if (result.emailed) {
      parts.push(t("pill.sentNow"));
    } else {
      parts.push(t("pill.noEmail"));
    }
    if (result.withdrawnOffers > 0) parts.push(t("pill.offer"));
    if (result.cancelledInterviews > 0) {
      parts.push(t("pill.interviews", { count: result.cancelledInterviews }));
    }
    if (result.emailWarning) parts.push(result.emailWarning);
    return parts.join(" ");
  }

  async function refresh(applicationId: string) {
    forget(applicationId);
    await load(applicationId);
  }

  async function decide(decision: ReviewDecision) {
    if (!card || moved || inFlight.current || performance.now() < readyAt.current || !maySwitch()) return;
    if (!navigator.onLine) {
      setNotice({ text: t("notice.offline") });
      return;
    }
    const target: ReviewCard = card;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const result = await decideReviewAction({
        applicationId: target.applicationId,
        expected: { stageId: target.stage.id, status: target.status },
        decision,
      });
      if (result.ok) {
        const outcome: Outcome =
          decision.kind === "reject"
            ? "rejected"
            : decision.toStageId === target.nextStage?.id
              ? "advanced"
              : "moved";
        announcement.current = describe(decision.kind, target.firstName, result);
        setLive(announcement.current);
        setPanel(null);
        forget(target.applicationId);
        dispatch({
          type: "decided",
          applicationId: target.applicationId,
          name: target.firstName,
          outcome,
          result,
        });
        return;
      }
      await refresh(target.applicationId);
      if (result.reason === "notAllowed") setNotice({ text: t("notice.notAllowed") });
      else if (result.reason === "refused") setNotice({ text: t("notice.refused") });
      // A conflict shows as the banner once the fresh card arrives.
      if (result.reason !== "offerNeedsConfirmation") setPanel(null);
    } catch (error) {
      console.error(error);
      const kind = classifyActionError(error, navigator.onLine);
      setNotice({
        text: t(kind === "offline" ? "notice.lost" : "notice.unknown", { name: target.firstName }),
      });
      await refresh(target.applicationId);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function undo() {
    if (!last || inFlight.current || !maySwitch()) return;
    const { applicationId, name, result } = last;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const undone = await undoReviewAction({ applicationId, token: result.undo });
      if (undone.ok) {
        const parts = [t("undo.done", { name })];
        if (undone.stageChanged) parts.push(t("undo.stageGone"));
        if (undone.portalMayHaveShown) parts.push(t("undo.portalSaw"));
        if (undone.withdrawnOffers > 0) parts.push(t("undo.offersLost"));
        if (undone.cancelledInterviews > 0) {
          parts.push(t("undo.interviewsLost", { count: undone.cancelledInterviews }));
        }
        announcement.current = parts.join(" ");
        setLive(announcement.current);
        setNotice({ text: announcement.current });
        setPanel(null);
        forget(applicationId);
        dispatch({ type: "undone", applicationId, state: undone.state });
        return;
      }
      const text = t(`undo.${undone.reason}`, { name });
      setNotice({ text });
      setLive(text);
      dispatch({ type: "forgetUndo" });
      await refresh(applicationId);
    } catch (error) {
      console.error(error);
      setNotice({ text: t("undo.failed") });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const advance = () => {
    if (card?.nextStage && card.can.move) {
      void decide({ kind: "move", toStageId: card.nextStage.id, notifyCandidate: moveEmailChoice(session.email.move, card.moveEmail[card.nextStage.id]) });
    }
  };
  const openPanel = (kind: Panel["kind"]) => {
    if (!card || !maySwitch()) return;
    setNotice(null);
    setPanel({ kind, applicationId: card.applicationId });
  };
  const confirmReject = (reasonCode: string, acknowledged: boolean) => {
    if (!card) return;
    void decide({
      kind: "reject",
      reasonCode,
      sendEmail: session.email.reject && card.hasEmail,
      templateId:
        session.email.templateId === BUILT_IN_REJECTION_TEMPLATE ? null : session.email.templateId,
      ...(card.hasSentOffer ? { acknowledgeOfferWithdrawal: acknowledged } : {}),
    });
  };
  const focusScorecard = () => {
    setTab("scorecard");
    // The tab has to be on screen before anything in it can take focus.
    requestAnimationFrame(() => scorecard.current?.focus());
  };
  const rate = (rating: ScorecardRating) => scorecard.current?.setRating(rating);
  const openProfile = (tabName?: string) => {
    if (!card) return;
    const params = new URLSearchParams({ application: card.applicationId });
    if (tabName) params.set("tab", tabName);
    window.open(`/dashboard/candidates/${card.candidateId}?${params}`, "_blank", "noopener");
  };

  // Over the card. Without the permission, or once closed, the profile says why.
  const openSchedule = () => {
    if (card?.status === "active") setScheduling(card.applicationId);
    else openProfile("interviews");
  };

  const canReject = Boolean(card?.can.reject && data.rejection);
  const idle = decidable && !open;
  useShortcut("review.advance", advance, { enabled: idle && Boolean(card?.nextStage && card.can.move) });
  useShortcut("review.move", () => openPanel("move"), {
    enabled: idle && Boolean(card?.can.move && card.moveTargets.length > 0),
  });
  useShortcut("review.reject", () => openPanel("reject"), { enabled: idle && canReject });
  useShortcut("review.scorecard", focusScorecard, { enabled: Boolean(card?.can.score) && !open });
  useShortcut("review.rate1", () => rate("strong"), { enabled: scoring });
  useShortcut("review.rate2", () => rate("mixed"), { enabled: scoring });
  useShortcut("review.rate3", () => rate("weak"), { enabled: scoring });
  useShortcut("review.schedule", () => openSchedule(), { enabled: Boolean(card) && !open && !scheduling });
  useShortcut("review.followUp", () => setFollowUp(true), { enabled: Boolean(card?.can.task) && !open });
  useShortcut("review.profile", () => openProfile(), { enabled: Boolean(card) && !open });
  useShortcut("review.next", () => leave("skipped"), { enabled: !done && !open && !busy });
  useShortcut("review.prev", back, { enabled: !open && !busy && session.index > 0 });
  useShortcut("review.undo", () => void undo(), { enabled: Boolean(last) && !open && !busy });
  useShortcut("review.exit", () => (open ? setPanel(null) : maySwitch() ? onExit() : undefined), {
    enabled: true,
  });
  useShortcut("help.open", openShortcutsHelp);

  const undoable = last
    ? !(last.result.emailed && !last.result.sendAt) &&
      (last.result.undo.kind === "move" || (card?.can.reactivate ?? true))
    : false;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-hairline bg-pure-snow px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[14px] font-semibold text-near-ink">
            <span className="tabular-nums" data-testid="review-progress">
              {done ? t("finished", { total }) : t("progress", { current: session.index + 1, total })}
            </span>
            {data.title ? <span className="font-normal text-soft-ink"> · {data.title}</span> : null}
          </h1>
          {data.total > total ? (
            <p className="text-[12px] text-soft-ink">{t("capped", { shown: total, total: data.total })}</p>
          ) : null}
          <div
            role="progressbar"
            aria-label={t("progressLabel")}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={session.index}
            className="mt-1.5 h-1 w-full max-w-sm overflow-hidden rounded-full bg-lime-wash"
          >
            <div
              className="h-full bg-chartreuse-signal motion-safe:transition-[width] motion-safe:duration-200"
              style={{ width: `${(session.index / total) * 100}%` }}
            />
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label={tFeedback("copyLink")}
          title={tFeedback("copyLink")}
          onClick={() => void copyReviewLink(session.items.map((entry) => entry.applicationId))}
        >
          <Link2 className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="hidden sm:inline-flex"
          aria-label={t("shortcuts")}
          onClick={openShortcutsHelp}
        >
          <Keyboard className="size-4" />
        </Button>
        <Button variant="outline" size="sm" onClick={() => (maySwitch() ? onExit() : undefined)}>
          <X className="size-4" />
          {t("exit")}
        </Button>
      </header>

      <p aria-live="polite" role="status" className="sr-only">
        {live}
      </p>

      {last || notice ? (
        <div className="space-y-2 px-4 pt-3">
          {last ? (
            <div
              data-testid="last-decision"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--radius-inner)] bg-sage-wash px-3 py-2 text-[13.5px] text-near-ink"
            >
              <span>
                {describe(last.result.undo.kind === "reject" ? "reject" : "move", last.name, last.result)}
              </span>
              {undoable ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  aria-keyshortcuts={ariaKeys("review.undo")}
                  onClick={() => void undo()}
                >
                  {t("undo.action")}
                  <Hint id="review.undo" />
                </Button>
              ) : null}
            </div>
          ) : null}
          {notice ? (
            <Callout tone="warning">
              <span>{notice.text}</span>
              {notice.discard ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-2"
                  onClick={() => {
                    setDraftVersion((value) => value + 1);
                    setNotice(null);
                  }}
                >
                  {t("notice.discard")}
                </Button>
              ) : null}
            </Callout>
          ) : null}
        </div>
      ) : null}

      {done ? (
        <div className="flex-1 overflow-y-auto px-4 pb-6">
          <ReviewSummary
            summary={sessionSummary(session)}
            onReviewSkipped={() => dispatch({ type: "reviewSkipped" })}
            onExit={onExit}
            onAskFeedback={
              data.canAskFeedback
                ? () => setAsking(session.items.slice(0, MAX_BULK_FEEDBACK).map((entry) => entry.applicationId))
                : undefined
            }
          />
          <BulkFeedbackDialog applicationIds={asking} onClose={() => setAsking(null)} />
        </div>
      ) : !card ? (
        entry.status === "loading" ? (
          <SessionSkeleton label={t("loading")} />
        ) : (
          <Centered>
            <p className="text-sm text-near-ink">
              {t(entry.status === "missing" ? "card.missing" : "card.loadError")}
            </p>
            <div className="flex justify-center gap-2">
              {entry.status === "error" ? (
                <Button variant="outline" onClick={() => void refresh(item.applicationId)}>
                  {t("retry")}
                </Button>
              ) : null}
              <Button onClick={() => leave("changed")}>{t("actions.next")}</Button>
            </div>
          </Centered>
        )
      ) : (
        <>
          <div role="group" aria-label={t("tabs.label")} className="flex gap-1 px-4 pt-3 lg:hidden">
            {(["resume", "application", "scorecard"] as const)
              .filter((name) => name !== "scorecard" || card.can.score)
              .map((name) => (
                <button
                  key={name}
                  type="button"
                  aria-pressed={tab === name}
                  onClick={() => setTab(name)}
                  className={cn(
                    "rounded-full px-3 py-1.5 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
                    tab === name ? "bg-near-ink text-pure-snow" : "bg-pure-snow text-soft-ink",
                  )}
                >
                  {t(`tabs.${name}`)}
                </button>
              ))}
          </div>

          <div
            key={card.applicationId}
            className="min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[55fr_45fr] lg:overflow-hidden"
          >
            <div className={cn("p-4 lg:block lg:overflow-y-auto", tab === "resume" ? "block" : "hidden")}>
              <ReviewResume card={card} />
            </div>
            <div
              className={cn(
                "space-y-6 p-4 lg:block lg:overflow-y-auto lg:border-l lg:border-hairline lg:bg-pure-snow",
                tab === "resume" ? "hidden" : "block",
              )}
            >
              {moved ? <MovedBanner card={card} /> : null}
              {moved ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      leave(
                        card.lastChange?.isMe
                          ? card.status === "rejected"
                            ? "rejected"
                            : "moved"
                          : "changed",
                      )
                    }
                  >
                    {t("banner.keep")}
                  </Button>
                  {card.status === "active" ? (
                    <Button
                      size="sm"
                      onClick={() => {
                        readyAt.current = performance.now() + ARM_DELAY_MS;
                        dispatch({
                          type: "accept",
                          applicationId: card.applicationId,
                          state: { stageId: card.stage.id, status: card.status },
                        });
                      }}
                    >
                      {t("banner.decide")}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {!moved && card.status !== "active" ? (
                <Callout tone="info">{t("banner.closed", { status: tStatus(card.status) })}</Callout>
              ) : null}
              <div className={cn("lg:block", tab === "application" ? "block" : "hidden")}>
                <ReviewApplication card={card} headingRef={heading} />
              </div>
              {card.can.score ? (
                <div className={cn("lg:block", tab === "scorecard" ? "block" : "hidden")}>
                  <ReviewScorecard
                    key={`${card.applicationId}:${card.stage.id}:${draftVersion}`}
                    ref={scorecard}
                    card={card}
                    workspaceId={data.workspaceId}
                    onDirty={setDirty}
                    onSaved={() => {
                      setNotice(null);
                      void load(card.applicationId);
                    }}
                    onFocusChange={setScoring}
                  />
                </div>
              ) : null}
            </div>
          </div>

          <footer className="max-h-[60dvh] space-y-3 overflow-y-auto border-t border-hairline bg-pure-snow px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            {open === "reject" && data.rejection ? (
              <RejectPanel
                key={card.applicationId}
                name={card.firstName}
                reasons={data.rejection.reasons.filter((reason) => !reason.archived)}
                hasSentOffer={card.hasSentOffer}
                busy={busy}
                onConfirm={confirmReject}
                onCancel={() => setPanel(null)}
              >
                <RejectionNoticeText card={card} data={data} sendEmail={session.email.reject} />
              </RejectPanel>
            ) : open === "move" ? (
              <MovePanel
                name={card.firstName}
                stages={card.moveTargets}
                busy={busy}
                onPick={(toStageId) =>
                  void decide({ kind: "move", toStageId, notifyCandidate: moveEmailChoice(session.email.move, card.moveEmail[toStageId]) })
                }
                onCancel={() => setPanel(null)}
              />
            ) : (
              <>
                <EmailChoice
                  card={card}
                  data={data}
                  email={session.email}
                  onChange={(email) => dispatch({ type: "email", email })}
                />
                <div className="flex flex-wrap items-center gap-2" aria-busy={busy}>
                  {card.can.move ? (
                    <Button
                      size="sm"
                      disabled={!decidable || !card.nextStage}
                      aria-keyshortcuts={ariaKeys("review.advance")}
                      onClick={advance}
                    >
                      {card.nextStage
                        ? t("actions.advanceTo", { stage: stageLabel(card.nextStage.name, tStages) })
                        : t("actions.advance")}
                      <Hint id="review.advance" />
                    </Button>
                  ) : null}
                  {card.can.move ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="hidden sm:inline-flex"
                      disabled={!decidable || card.moveTargets.length === 0}
                      aria-keyshortcuts={ariaKeys("review.move")}
                      onClick={() => openPanel("move")}
                    >
                      {t("actions.move")}
                      <Hint id="review.move" />
                    </Button>
                  ) : null}
                  {canReject ? (
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={!decidable}
                      aria-keyshortcuts={ariaKeys("review.reject")}
                      onClick={() => openPanel("reject")}
                    >
                      {t("actions.reject")}
                      <Hint id="review.reject" />
                    </Button>
                  ) : null}
                  <div className="hidden items-center gap-2 sm:flex">
                    {card.can.task ? (
                      <Button variant="ghost" size="sm" onClick={() => setFollowUp(true)}>
                        {t("actions.followUp")}
                        <Hint id="review.followUp" />
                      </Button>
                    ) : null}
                    <Button variant="ghost" size="sm" onClick={openSchedule}>
                      {t("actions.schedule")}
                      <Hint id="review.schedule" />
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => openProfile()}>
                      {t("actions.profile")}
                      <Hint id="review.profile" />
                    </Button>
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="sm:hidden" aria-label={t("actions.more")}>
                        <MoreHorizontal className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      {card.can.move ? (
                        <DropdownMenuItem
                          disabled={!decidable || card.moveTargets.length === 0}
                          onSelect={() => openPanel("move")}
                        >
                          {t("actions.move")}
                        </DropdownMenuItem>
                      ) : null}
                      {card.can.task ? (
                        <DropdownMenuItem onSelect={() => setFollowUp(true)}>
                          {t("actions.followUp")}
                        </DropdownMenuItem>
                      ) : null}
                      <DropdownMenuItem onSelect={openSchedule}>
                        {t("actions.schedule")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => openProfile()}>{t("actions.profile")}</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <div className="ml-auto flex items-center gap-2">
                    {busy ? <span className="text-[13px] text-soft-ink">{t("saving")}</span> : null}
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy || session.index === 0}
                      aria-label={t("actions.previous")}
                      aria-keyshortcuts={ariaKeys("review.prev")}
                      onClick={back}
                    >
                      <ChevronLeft className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      aria-keyshortcuts={ariaKeys("review.next")}
                      onClick={() => leave("skipped")}
                    >
                      {card.status === "active" ? t("actions.skip") : t("actions.next")}
                      <Hint id="review.next" />
                      <ChevronRight className="size-4" />
                    </Button>
                  </div>
                </div>
              </>
            )}
          </footer>
        </>
      )}

      {scheduling ? (
        <ScheduleLauncher
          applicationId={scheduling}
          onClose={() => setScheduling(null)}
          onUnavailable={() => openProfile("interviews")}
        />
      ) : null}

      {card && followUp ? (
        <FollowUpDialog
          open={followUp}
          onOpenChange={setFollowUp}
          name={card.name}
          target={{
            candidateId: card.candidateId,
            applicationId: card.applicationId,
            jobId: card.job.id,
            jobTitle: card.job.title,
          }}
          members={data.members}
          currentUserId={data.userId}
        />
      ) : null}
      <ShortcutsDialog />
    </div>
  );
}

function MovedBanner({ card }: { card: ReviewCard }) {
  const t = useTranslations("features.reviewSession.banner");
  const tStatus = useTranslations("features.reviewSession.status");
  const tStages = useTranslations("labels.pipeline.stages");
  const locale = useLocale();
  const change = card.lastChange;
  const when = change ? formatRelative(new Date(change.at), locale) : "";
  return (
    <Callout tone="warning">
      <p data-testid="moved-banner">
        {change?.isMe
          ? t("movedByYou", { when })
          : change?.actorName
            ? t("movedBy", { actor: change.actorName, when })
            : t("movedBySomeone")}{" "}
        {t("now", { stage: stageLabel(card.stage.name, tStages), status: tStatus(card.status) })}
      </p>
    </Callout>
  );
}

function Hint({ id }: { id: ShortcutId }) {
  return (
    <Kbd className="ml-1 hidden h-5 min-w-5 text-[11px] lg:inline-flex">
      {shortcutKeys(id).map(displayKey).join(" ")}
    </Kbd>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid flex-1 place-items-center p-6">
      <Card className="w-full max-w-sm gap-4 px-6 py-8 text-center">{children}</Card>
    </div>
  );
}

function SessionSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="grid flex-1 gap-4 p-4 lg:grid-cols-[55fr_45fr]">
      <Skeleton className="h-[60dvh]" />
      <div className="space-y-3">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-40" />
      </div>
    </div>
  );
}
