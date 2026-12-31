"use client";

import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import {
  listPortalMessagesAction,
  markPortalMessagesReadAction,
  sendPortalMessageAction,
} from "./message-actions";
import type { PortalConversation } from "./messages";
import { useViewerTimeZone } from "@/lib/date-hydration";

const POLL_MS = 20_000;
const MAX_LENGTH = 2000;

/** Plain text with its web addresses clickable. Nothing else is ever a link. */
function MessageText({ body }: { body: string }) {
  const parts = body.split(/(https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]}])/g);
  return parts.map((part, index) =>
    index % 2 ? (
      <a
        key={index}
        href={part}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
      >
        {part}
      </a>
    ) : (
      <Fragment key={index}>{part}</Fragment>
    ),
  );
}

export function PortalMessages({
  applicationId,
  company,
  initial,
}: {
  applicationId: string;
  company: string;
  initial: PortalConversation;
}) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.portal.PortalMessages");
  const locale = useLocale();
  const router = useRouter();
  const ids = useId();
  const [conversation, setConversation] = useState(initial);
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  // One per compose: kept until it is stored, so a retry never repeats it.
  const clientId = useRef<string | null>(null);
  const busy = useRef(false);
  const teamMessages = conversation.messages.filter((message) => !message.mine).length;

  const refresh = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    try {
      const next = await listPortalMessagesAction({ applicationId });
      if (next) setConversation(next);
    } catch {
      // Offline: the next tick tries again.
    }
  }, [applicationId]);

  useEffect(() => {
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    const onReturn = () => void refresh();
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("online", onReturn);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("online", onReturn);
    };
  }, [refresh]);

  useEffect(() => {
    if (teamMessages === 0) return;
    markPortalMessagesReadAction({ applicationId })
      // The unread count in the navigation is drawn by the server.
      .then(({ read }) => {
        if (read > 0) router.refresh();
      })
      .catch(() => undefined);
  }, [applicationId, teamMessages, router]);

  async function send() {
    const text = body.trim();
    if (!text || busy.current) return;
    busy.current = true;
    setSending(true);
    setError(null);
    setSent(false);
    clientId.current ??= crypto.randomUUID();
    try {
      const result = await sendPortalMessageAction({ applicationId, body: text, clientId: clientId.current });
      if (result.ok) {
        clientId.current = null;
        setBody("");
        setSent(true);
        if (result.conversation) setConversation(result.conversation);
      } else {
        setError(result.error);
      }
    } catch {
      setError(t("offline"));
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  const when = new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" });

  return (
    <section id="messages" aria-labelledby={`${ids}-title`} className="scroll-mt-24 space-y-3">
      <h2 id={`${ids}-title`} className="text-[17px] font-semibold text-near-ink">
        {t("title")}
      </h2>
      <div className="space-y-4 rounded-2xl border border-hairline bg-card p-4 sm:p-5">
        {conversation.messages.length === 0 ? (
          <p className="text-[13.5px] leading-5 text-soft-ink">{t("empty")}</p>
        ) : null}
        {/* A log announces what is added without moving focus. */}
        <ol role="log" aria-labelledby={`${ids}-title`} className="space-y-3 empty:hidden">
          {conversation.messages.map((message) => (
            <li key={message.id} className={cn("flex flex-col gap-1", message.mine ? "items-end" : "items-start")}>
              <p className="flex flex-wrap items-baseline gap-x-2 text-[12px] text-soft-ink">
                <span className="font-semibold text-near-ink">
                  {message.mine ? t("you") : t("team", { company })}
                </span>
                {/* Formatted in the viewer's own time zone, unknown to the server. */}
                <time dateTime={message.sentAt} suppressHydrationWarning>
                  {when.format(new Date(message.sentAt))}
                </time>
              </p>
              <p
                className={cn(
                  "max-w-[min(100%,36rem)] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-[14px] leading-6 text-near-ink [overflow-wrap:anywhere]",
                  message.mine ? "bg-lime-wash" : "bg-card-inset",
                )}
              >
                {message.body ? <MessageText body={message.body} /> : <span className="text-soft-ink">{t("noText")}</span>}
              </p>
            </li>
          ))}
        </ol>

        {conversation.open ? (
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <label htmlFor={`${ids}-body`} className="block text-[13px] font-medium text-near-ink">
              {t("label")}
            </label>
            <Textarea
              id={`${ids}-body`}
              value={body}
              rows={3}
              maxLength={MAX_LENGTH}
              placeholder={t("placeholder")}
              aria-describedby={`${ids}-hint`}
              readOnly={sending}
              onChange={(event) => {
                setBody(event.target.value);
                setSent(false);
                // Other words are another message.
                clientId.current = null;
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
            {error ? (
              <p role="alert" className="text-[13px] text-destructive">
                {error}
              </p>
            ) : null}
            <p role="status" className="text-[13px] text-soft-ink empty:hidden">
              {sent ? t("sent", { company }) : ""}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p id={`${ids}-hint`} className="text-[12px] text-soft-ink">
                {t("hint", { count: body.length, max: MAX_LENGTH })}
              </p>
              <Button type="submit" className="min-h-11 max-sm:w-full" disabled={sending || !body.trim()}>
                {sending ? t("sending") : error ? t("retry") : t("send")}
              </Button>
            </div>
          </form>
        ) : (
          <p className="text-[13.5px] leading-5 text-soft-ink">{t("closed", { company })}</p>
        )}
      </div>
    </section>
  );
}
