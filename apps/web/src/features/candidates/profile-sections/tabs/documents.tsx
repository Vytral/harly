"use client";

import type { Route } from "next";
import Link from "next/link";
import { FilePlus2, Folder } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useTranslations } from "next-intl";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

function DocumentsSection({ context }: ProfileSectionProps) {
  const t = useTranslations("candidates.profileTabs");
  const { candidateId, candidateName, openGenerateDocument } = context;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] bg-card px-5 py-4 shadow-[var(--shadow-card)]">
      <div className="min-w-0">
        <h2 className="text-title font-semibold text-near-ink">{t("documents")}</h2>
        <p className="text-small text-soft-ink">
          {t("documentsDescription", { name: candidateName })}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" asChild>
          <Link href={`/dashboard/documents?candidateId=${candidateId}` as Route}>
            <Folder className="size-4" />
            {t("viewAll")}
          </Link>
        </Button>
        <Button size="sm" onClick={openGenerateDocument}>
          <FilePlus2 className="size-4" />
          {t("generateDocument")}
        </Button>
      </div>
    </div>
  );
}

export const documentsSection: ProfileTabSection = {
  id: "documents",
  region: "profile",
  order: 20,
  Component: DocumentsSection,
};
