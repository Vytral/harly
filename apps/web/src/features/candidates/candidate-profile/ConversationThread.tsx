"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Mail, Paperclip } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import { UserAvatar } from "@/components/ui/UserAvatar";
import {
  markMailboxThreadReadAction,
  replyMailboxThreadAction,
  suggestMailboxReplyAction,
} from "@/features/mailbox/actions";
import { MailComposer, type ComposerTemplate } from "@/features/mailbox/MailComposer";
import { toast } from "@/lib/notification-island/toast";
import { RelativeTime } from "@/lib/date-hydration";
import { cn } from "@/lib/utils";

import {
  conversationCounterpart,
  conversationStatus,
  senderDisplayName,
} from "./conversation";
import type { CandidateMessage } from "./types";

export function ConversationThread({
  conversation,
  candidateName,
  candidateAvatarUrl,
  candidateEmail,
  aiConfigured,
  templates = [],
}: {
  conversation: CandidateMessage[];
  candidateName: string;
  candidateAvatarUrl?: string | null;
  candidateEmail: string;
  aiConfigured: boolean;
  templates?: ComposerTemplate[];
}) {
  const t = useTranslations("features.candidates.conversationThread");
  const router = useRouter();
  const [replying, setReplying] = useState(false);
  const first = conversation[0]!;
  const last = conversation[conversation.length - 1]!;
  const threadId = first.threadId;
  const portal = Boolean(first.portal);
  const status = conversationStatus(conversation);
  const replySubject = /^re:/i.test(first.subject) ? first.subject : `Re: ${first.subject}`;

  async function markRead() {
    if (!threadId) return;
    const result = await markMailboxThreadReadAction({ threadId });
    if (!result.ok) {
      toast.error(result.error ?? t("markReadFailed"));
      return;
    }
    router.refresh();
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-border/70 bg-card shadow-sm">
      <div className="flex items-start justify-between gap-3 border-b border-border/60 px-5 py-4">
        <div className="flex min-w-0 items-start gap-3">
          <UserAvatar name={candidateName} src={candidateAvatarUrl} size="sm" className="mt-0.5 shrink-0" />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{first.subject}</p>
            {portal ? (
              <p className="mt-0.5 text-xs font-medium text-near-ink">{t("portalNote")}</p>
            ) : null}
            <p className="mt-0.5 truncate text-xs text-muted-foreground">
              {candidateName} · {t("messageCount", { count: conversation.length })} ·{" "}
              <RelativeTime value={last.createdAt} />
            </p>
          </div>
        </div>
        <StatusPill
          tone={
            status === "failed" || status === "bounced" || status === "complained"
              ? "danger"
              : status === "unread"
                ? "info"
                : "neutral"
          }
        >
          {t(`status.${status}`)}
        </StatusPill>
      </div>

      <div className="space-y-3 px-5 py-4">
        {conversation.map((message) => {
          const inbound = message.direction === "inbound";
          return (
            <div
              key={message.id}
              className={cn("flex", inbound ? "justify-start" : "justify-end")}
            >
              <div
                className={cn(
                  "flex max-w-[85%] flex-col gap-1.5",
                  inbound ? "items-start" : "items-end",
                )}
              >
                <div
                  className={cn(
                    "flex items-center gap-2 text-xs text-muted-foreground",
                    !inbound && "flex-row-reverse",
                  )}
                >
                  <span className="font-medium text-foreground/80">
                    {inbound
                      ? (senderDisplayName(message.fromEmail) ?? t("candidateFallback"))
                      : t("you")}
                  </span>
                  <RelativeTime value={message.createdAt} />
                </div>
                <div
                  className={cn(
                    "rounded-2xl px-4 py-2.5 text-sm",
                    inbound
                      ? "bg-muted/60 text-foreground"
                      : "bg-primary/10 text-foreground",
                  )}
                >
                  <p className="whitespace-pre-line">{message.body}</p>
                </div>
                {message.status === "bounced" || message.status === "complained" ? (
                  <p role="status" className="text-xs text-destructive">
                    {t(`deliveryProblem.${message.status}`)}
                  </p>
                ) : null}
                {message.attachments.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {message.attachments.map((attachment, index) => (
                      <a
                        key={`${attachment.storageKey}-${index}`}
                        href={
                          attachment.id
                            ? `/api/mailbox/attachments/${encodeURIComponent(attachment.id)}`
                            : `/api/inbound-email/attachments/${message.id}/${index}`
                        }
                        className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs text-muted-foreground"
                      >
                        <Paperclip className="size-3" />
                        {attachment.filename}
                      </a>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      {replying && threadId ? (
        <div className="border-t border-border/60 bg-card-inset/40 px-5 py-4">
          <MailComposer
            to={portal ? candidateEmail : conversationCounterpart(conversation, candidateEmail)}
            showSubject={false}
            defaultSubject={replySubject}
            placeholder={t("replyPlaceholder", { name: candidateName })}
            sendLabel={t("sendReply")}
            templates={templates}
            aiConfigured={aiConfigured}
            autoFocus
            editorMinHeight="4.5rem"
            onCancel={() => setReplying(false)}
            onDraftAI={async () => {
              const result = await suggestMailboxReplyAction({ threadId });
              if (!("draft" in result) || !result.draft) {
                if (!result.ok) toast.error(result.error ?? t("draftFailed"));
                return null;
              }
              return { body: result.draft.body };
            }}
            onSend={async ({ subject, text, html, attachments, idempotencyKey }) => {
              const result = await replyMailboxThreadAction({
                threadId,
                body: text,
                html,
                subject,
                idempotencyKey,
                attachments: attachments.map((file) => ({
                  filename: file.filename,
                  contentType: file.contentType,
                  base64: file.base64,
                })),
              });
              if (!result.ok) {
                // A portal reply is stored even when its email failed.
                if (portal) router.refresh();
                return {
                  ok: false,
                  error: "error" in result ? result.error : undefined,
                  code: "code" in result ? result.code : undefined,
                };
              }
              // Answering the candidate counts as having read what they wrote.
              await markMailboxThreadReadAction({ threadId });
              const copyNotSaved = "sentCopySaved" in result && result.sentCopySaved === false;
              const warning = "warning" in result ? result.warning : undefined;
              if (warning) toast.warning(warning);
              else if (copyNotSaved) toast.warning(t("sentCopyNotSaved"));
              else toast.success(t("replySent"));
              setReplying(false);
              router.refresh();
              return { ok: true };
            }}
          />
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 border-t border-border/60 px-5 py-3">
          {threadId ? (
            <div className="flex items-center gap-4">
              <Link
                href={`/dashboard/inbox?thread=${encodeURIComponent(threadId)}`}
                className="text-xs font-semibold text-foreground underline underline-offset-4"
              >
                {t("openInInbox")}
              </Link>
              {status === "unread" ? (
                <button
                  type="button"
                  onClick={() => void markRead()}
                  className="text-xs font-semibold text-soft-ink underline underline-offset-4 hover:text-near-ink"
                >
                  {t("markRead")}
                </button>
              ) : null}
            </div>
          ) : (
            <span />
          )}
          {threadId ? (
            <Button size="sm" variant="outline" onClick={() => setReplying(true)}>
              <Mail className="size-4" />
              {t("reply")}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
