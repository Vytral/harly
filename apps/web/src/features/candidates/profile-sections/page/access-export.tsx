import Link from "next/link";
import type { Route } from "next";
import { FileArchive } from "lucide-react";

import { Button } from "@/components/ui/button";
import { getTranslations } from "@/i18n/server";

import { definePageSection } from "./types";

export const accessExportSection = definePageSection({
  id: "access-export",
  region: "side",
  order: 90,
  isVisible: ({ permissions }) => permissions.canExportAccess,
  load: () => getTranslations("features.privacy.accessExport"),
  Component: ({ context: { candidate }, data: t }) => (
    <Button asChild variant="outline" size="sm" className="w-full">
      <Link href={`/dashboard/candidates/${candidate.id}/access-export` as Route} prefetch={false}>
        <FileArchive aria-hidden className="size-4" />
        {t("open")}
      </Link>
    </Button>
  ),
});
