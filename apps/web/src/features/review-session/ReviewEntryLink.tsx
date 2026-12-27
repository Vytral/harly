"use client";

import { useEffect, useRef } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

import { reviewSessionHref } from "./shared";

/** "Start reviewing" above the queue. It takes focus, so `g r` then Enter starts. */
export function StartReviewingLink() {
  const t = useTranslations("features.reviewSession.entry");
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => link.current?.focus({ preventScroll: true }), []);
  return (
    <Button asChild size="sm">
      <Link ref={link} href={reviewSessionHref({ kind: "queue" }) as Route}>
        {t("start")}
      </Link>
    </Button>
  );
}
