"use client";

import { useState, useTransition } from "react";
import { Bell, BellOff, BellRing, ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/lib/notification-island/toast";

import type { FollowState, FollowTarget } from "./follow";
import { setFollowAction } from "./preference-actions";
import type { SubscriptionState } from "./settings";

/** Follow or mute a job or a candidate. It changes notices, never access. */
export function FollowButton({ target, initial }: { target: FollowTarget; initial: FollowState }) {
  const t = useTranslations("features.comms.follow");
  const [current, setCurrent] = useState(initial);
  const [pending, startTransition] = useTransition();
  const kind = "jobId" in target ? "job" : "candidate";
  const value = current.state ?? "default";
  const Icon = current.state === "following" ? BellRing : current.state === "muted" ? BellOff : Bell;

  const reason =
    current.state === "following"
      ? t(`${kind}.following`)
      : current.state === "muted"
        ? t(`${kind}.muted`)
        : current.fromJob
          ? t(current.fromJob === "muted" ? "jobMuted" : "jobFollowed")
          : current.because
            ? t(`because.${kind}.${current.because}`)
            : t(`${kind}.default`);

  function choose(next: string) {
    startTransition(async () => {
      try {
        setCurrent(
          await setFollowAction({
            target,
            state: next === "default" ? null : (next as SubscriptionState),
          }),
        );
      } catch {
        toast.error(t("failed"));
      }
    });
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" disabled={pending}>
          <Icon className="size-4" />
          {current.state === "following" ? t("followingLabel") : current.state === "muted" ? t("mutedLabel") : t("label")}
          <ChevronDown className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-1.5rem)]">
        <DropdownMenuLabel className="font-normal text-soft-ink">{reason}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup value={value} onValueChange={choose}>
          <DropdownMenuRadioItem value="following">{t("follow")}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="default">{t("default")}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="muted">{t("mute")}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <p className="px-2 py-1.5 text-small text-soft-ink">{t("mutedKeeps")}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
