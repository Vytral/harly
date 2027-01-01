"use client";

import { CalendarSyncIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import {
  checkCalendarFeedAction,
  removeCalendarFeedAction,
  saveCalendarFeedAction,
  testCalendarFeedAction,
} from "./calendar-feed-actions";
import type {
  CalendarFeedCheck,
  CalendarFeedResult,
  CalendarFeedView,
} from "./calendar-feed-shared";
import { useViewerTimeZone } from "@/lib/date-hydration";

export const CALENDAR_FEED_ANCHOR = "calendar-feed";

type Message = { tone: "success" | "error"; text: string };

export function CalendarFeedCard({ initial }: { initial: CalendarFeedView }) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.scheduling.calendarFeed");
  const locale = useLocale();
  const router = useRouter();
  const [view, setView] = useState(initial);
  const [url, setUrl] = useState("");
  const [message, setMessage] = useState<Message>();
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const { feed } = view;

  function run<T>(action: () => Promise<CalendarFeedResult<T>>, done: (data: T) => string) {
    setMessage(undefined);
    startTransition(async () => {
      try {
        const result = await action();
        setMessage(
          result.ok
            ? { tone: "success", text: done(result.data) }
            : { tone: "error", text: t(`errors.${result.error}`) },
        );
      } catch {
        setMessage({ tone: "error", text: t("errors.failed") });
      }
    });
  }

  const address = () => {
    const form = new FormData();
    form.set("url", url);
    return form;
  };

  const checked = ({ view: next, blocks }: CalendarFeedCheck) => {
    setView(next);
    // The bookable times above depend on what the feed says.
    router.refresh();
    return t("found", { count: blocks });
  };

  const when = feed?.lastOkAt
    ? new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" }).format(
        new Date(feed.lastOkAt),
      )
    : null;

  return (
    <Card id={CALENDAR_FEED_ANCHOR} className="scroll-mt-20">
      <CardHeader>
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <CalendarSyncIcon className="size-4" aria-hidden />
          {t("title")}
        </h2>
        <p className="text-small text-soft-ink">{t("description")}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        {!view.supported ? (
          <Callout tone="info">{t("unsupported")}</Callout>
        ) : (
          <>
            {feed ? (
              <div className="space-y-2">
                <p className="text-sm font-medium">{t("connected")}</p>
                <p className="text-small text-soft-ink" suppressHydrationWarning>
                  {when ? t("lastRead", { when }) : t("neverRead")}
                </p>
                {feed.problem ? (
                  <Callout tone="warning">
                    {t("problem", { reason: t(`errors.${feed.problem}`) })} {t("notChecked")}
                  </Callout>
                ) : null}
              </div>
            ) : null}

            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                run(
                  () => saveCalendarFeedAction(address()),
                  (data) => {
                    setUrl("");
                    return `${t("saved")} ${checked(data)}`;
                  },
                );
              }}
            >
              <Label htmlFor="calendar-feed-url">{feed ? t("replaceLabel") : t("urlLabel")}</Label>
              <Input
                id="calendar-feed-url"
                type="text"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                required
                aria-describedby="calendar-feed-hint"
                placeholder="https://"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
              <p id="calendar-feed-hint" className="text-small text-soft-ink">
                {t("urlHint")}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" disabled={pending || !url.trim()}>
                  {feed ? t("replace") : t("add")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending || !url.trim()}
                  onClick={() =>
                    run(
                      () => testCalendarFeedAction(address()),
                      ({ blocks }) => t("found", { count: blocks }),
                    )
                  }
                >
                  {t("test")}
                </Button>
              </div>
            </form>

            {feed ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => run(checkCalendarFeedAction, checked)}
                >
                  {t("check")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={confirming ? "destructive" : "ghost"}
                  disabled={pending}
                  onClick={() => {
                    if (!confirming) return setConfirming(true);
                    setConfirming(false);
                    run(removeCalendarFeedAction, (next) => {
                      setView(next);
                      router.refresh();
                      return t("removed");
                    });
                  }}
                  onBlur={() => setConfirming(false)}
                >
                  {confirming ? t("confirmRemove") : t("remove")}
                </Button>
              </div>
            ) : null}
          </>
        )}

        {/* Always present, so a screen reader hears what appears in it. */}
        <div role="status" aria-live="polite">
          {pending ? <p className="text-small text-soft-ink">{t("working")}</p> : null}
          {message ? (
            <p className={message.tone === "error" ? "text-small text-danger-rust" : "text-small"}>
              {message.text}
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
