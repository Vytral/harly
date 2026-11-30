"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type ApplicationChoiceRow = {
  /** Identifies the row in the result (the candidate id). */
  key: string;
  name: string;
  options: Array<{ id: string; label: string }>;
  /** Preselected option: the application the row stands for. */
  defaultId: string;
};

/**
 * A candidate can have several applications, and a decision is about exactly
 * one. When a bulk or row action reaches candidates whose application is not
 * pinned down, this asks which application each action applies to, instead of
 * silently picking the latest.
 */
export function ApplicationChoiceDialog({
  rows,
  onConfirm,
  onCancel,
}: {
  /** Open while there are rows to resolve. */
  rows: ApplicationChoiceRow[] | null;
  onConfirm: (chosen: Map<string, string>) => void;
  onCancel: () => void;
}) {
  return (
    <Dialog open={rows !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent size="lg">
        {/* Unmounts when closed, so every open starts from the defaults. */}
        {rows ? <ChoiceBody rows={rows} onConfirm={onConfirm} onCancel={onCancel} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ChoiceBody({
  rows,
  onConfirm,
  onCancel,
}: {
  rows: ApplicationChoiceRow[];
  onConfirm: (chosen: Map<string, string>) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("features.candidates.applicationChoice");
  const [chosen, setChosen] = useState(
    () => new Map(rows.map((row) => [row.key, row.defaultId])),
  );
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description", { count: rows.length })}</DialogDescription>
      </DialogHeader>
      <div className="max-h-[50vh] space-y-3 overflow-y-auto">
        {rows.map((row) => (
          <div key={row.key} className="space-y-1.5">
            <Label>{row.name}</Label>
            <Select
              value={chosen.get(row.key)}
              onValueChange={(id) => setChosen((current) => new Map(current).set(row.key, id))}
            >
              <SelectTrigger className="w-full" aria-label={t("selectFor", { name: row.name })}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {row.options.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button onClick={() => onConfirm(chosen)}>{t("continue")}</Button>
      </DialogFooter>
    </>
  );
}
