"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { Copy, Download, MoreHorizontal } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/lib/notification-island/toast";

import { duplicateAutomationAction, exportAutomationAction } from "../actions";

function download(fileName: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

/** Duplicate and export, for one automation of the list. */
export function AutomationRowActions({ id, name }: { id: string; name: string }) {
  const t = useTranslations("features.automations.portability");
  const router = useRouter();
  const [asking, setAsking] = useState<"duplicate" | "export" | null>(null);
  const [pending, startTransition] = useTransition();

  function confirm() {
    startTransition(async () => {
      if (asking === "duplicate") {
        const result = await duplicateAutomationAction(id);
        if (!result.ok) toast.error(result.error);
        else {
          toast.success(t("duplicate.done", { name: result.data.name }));
          router.push(`/dashboard/automations/${result.data.id}` as Route);
        }
      } else {
        const result = await exportAutomationAction(id);
        if (!result.ok) toast.error(result.error);
        else {
          download(result.data.fileName, result.data.content);
          const left = result.data.withheldStepIds.length;
          toast.success(left ? t("export.doneWithheld", { count: left }) : t("export.done"));
        }
      }
      setAsking(null);
    });
  }

  const kind = asking ?? "export";
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon" aria-label={t("actions", { name })}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setAsking("duplicate")}>
            <Copy className="size-4" /> {t("duplicate.action")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setAsking("export")}>
            <Download className="size-4" /> {t("export.action")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={asking !== null} onOpenChange={(open) => (open ? undefined : setAsking(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t(`${kind}.title`, { name })}</DialogTitle>
            <DialogDescription>{t(`${kind}.description`)}</DialogDescription>
          </DialogHeader>
          <ul className="ml-4 list-disc space-y-1 text-sm text-soft-ink">
            {kind === "export" ? (
              <>
                <li>{t("export.secrets")}</li>
                <li>{t("export.people")}</li>
                <li>{t("export.records")}</li>
                <li>{t("export.history")}</li>
                <li>{t("export.check")}</li>
              </>
            ) : (
              <>
                <li>{t("duplicate.history")}</li>
                <li>{t("duplicate.approval")}</li>
                <li>{t("duplicate.webhooks")}</li>
              </>
            )}
          </ul>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAsking(null)}>
              {t("cancel")}
            </Button>
            <Button type="button" onClick={confirm} disabled={pending}>
              {t(`${kind}.confirm`)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
