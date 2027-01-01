"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { BUILT_IN_REJECTION_TEMPLATE } from "@/features/rejection-reasons/shared";

import { holdDuration, rejectionNotice } from "./email-copy";
import type { SessionState } from "./session-state";
import type { ReviewCard, ReviewSessionData } from "./shared";

/** What a rejection of this person will do, with the exact hold in force. */
export function RejectionNoticeText({
  card,
  data,
  sendEmail,
}: {
  card: ReviewCard;
  data: ReviewSessionData;
  sendEmail: boolean;
}) {
  const t = useTranslations("features.reviewSession.email");
  const notice = rejectionNotice({
    sendEmail,
    hasEmail: card.hasEmail,
    holdMinutes: data.holdMinutes,
    portalShowsStatus: data.portalShowsStatus,
    hasSentOffer: card.hasSentOffer,
  });
  const duration = holdDuration(data.holdMinutes);
  return (
    <div className="space-y-1 text-[13px] text-soft-ink">
      <p data-testid="rejection-notice">
        {t(notice, {
          name: card.firstName,
          duration: t(duration.unit, { count: duration.count }),
        })}
      </p>
      {card.hasSentOffer ? <p className="text-destructive">{t("offer")}</p> : null}
      {card.upcomingInterviews > 0 ? (
        <p>{t("interviews", { count: card.upcomingInterviews })}</p>
      ) : null}
    </div>
  );
}

/** The session's email choices, picked once and always in view. */
export function EmailChoice({
  card,
  data,
  email,
  onChange,
}: {
  card: ReviewCard;
  data: ReviewSessionData;
  email: SessionState["email"];
  onChange: (email: Partial<SessionState["email"]>) => void;
}) {
  const t = useTranslations("features.reviewSession.email");
  const id = useId();
  const templates = data.rejection?.templates ?? [];
  // The switch answers for the advance button.
  const rule = card.nextStage ? card.moveEmail[card.nextStage.id] : undefined;

  return (
    <div className="flex flex-col gap-2">
      {card.can.reject && data.rejection && card.status === "active" ? (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label htmlFor={`${id}-reject`} className="flex items-center gap-2 text-[13.5px] text-near-ink">
              <Switch
                id={`${id}-reject`}
                checked={email.reject}
                onCheckedChange={(reject) => onChange({ reject })}
              />
              {t("sendRejection")}
            </label>
            {email.reject ? (
              <Select value={email.templateId} onValueChange={(templateId) => onChange({ templateId })}>
                <SelectTrigger aria-label={t("template")} className="h-8 w-56 max-w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {templates.map((template) => (
                    <SelectItem key={template.id} value={template.id}>
                      {template.name}
                    </SelectItem>
                  ))}
                  <SelectItem value={BUILT_IN_REJECTION_TEMPLATE}>{t("builtIn")}</SelectItem>
                </SelectContent>
              </Select>
            ) : null}
          </div>
          <RejectionNoticeText card={card} data={data} sendEmail={email.reject} />
        </div>
      ) : null}
      {card.can.move && card.status === "active" ? (
        rule?.off ? (
          <p className="text-[13px] text-soft-ink">{t("moveOff", { name: card.firstName })}</p>
        ) : (
          <label htmlFor={`${id}-move`} className="flex items-center gap-2 text-[13.5px] text-near-ink">
            <Switch
              id={`${id}-move`}
              checked={email.move ?? Boolean(rule?.automatic)}
              onCheckedChange={(move) => onChange({ move })}
            />
            {rule?.automatic ? t("moveAutomatic", { name: card.firstName }) : t("notifyMove")}
          </label>
        )
      ) : null}
    </div>
  );
}
