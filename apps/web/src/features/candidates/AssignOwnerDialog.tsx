"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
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
import {
  listOwnerOptionsAction,
  setApplicationOwnerAction,
} from "@/features/applications/ownership-actions";
import { toast } from "@/lib/notification-island/toast";

import { canSaveOwnerChoice, initialOwnerChoice, NO_OWNER } from "./owner-selection";

type Option = { userId: string; name: string };

/**
 * Set the owner (the accountable recruiter) of one or several applications.
 * The people offered are those who can see every selected job; the server
 * checks it again.
 */
export function AssignOwnerDialog({
  open,
  onOpenChange,
  applicationIds,
  subject,
  currentOwnerId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationIds: readonly string[];
  /** A name for one application, or a count for several; shown in the description. */
  subject: string;
  currentOwnerId?: string | null;
  onDone?: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        {/* Unmounts when closed, so every open loads fresh options. */}
        {open ? (
          <OwnerForm
            key={applicationIds.join(",")}
            applicationIds={applicationIds}
            subject={subject}
            currentOwnerId={currentOwnerId}
            onClose={() => onOpenChange(false)}
            onDone={onDone}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function OwnerForm({
  applicationIds,
  subject,
  currentOwnerId,
  onClose,
  onDone,
}: {
  applicationIds: readonly string[];
  subject: string;
  currentOwnerId?: string | null;
  onClose: () => void;
  onDone?: () => void;
}) {
  const t = useTranslations("features.candidates.ownership");
  const router = useRouter();
  const id = useId();
  const [options, setOptions] = useState<Option[] | null>(null);
  const [value, setValue] = useState(() => initialOwnerChoice(applicationIds.length, currentOwnerId));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // A stable key: callers pass a fresh array on every render.
  const idsKey = applicationIds.join(",");
  useEffect(() => {
    let active = true;
    void listOwnerOptionsAction(idsKey.split(",")).then((result) => {
      if (!active) return;
      if (result.success) setOptions(result.members);
      else setError(result.error);
    });
    return () => {
      active = false;
    };
  }, [idsKey]);

  const canSave = !pending && canSaveOwnerChoice(value, options);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setError(null);
    startTransition(async () => {
      const result = await setApplicationOwnerAction({
        applicationIds: [...applicationIds],
        ownerId: value === NO_OWNER ? null : value,
      });
      if (!result.success) {
        setError(result.error);
        return;
      }
      toast.success(
        value === NO_OWNER
          ? t("cleared", { count: result.changed })
          : t("assigned", { count: result.changed }),
      );
      onDone?.();
      router.refresh();
      onClose();
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description", { subject })}</DialogDescription>
      </DialogHeader>

      <div className="space-y-1.5">
        <Label htmlFor={`${id}-owner`}>{t("ownerLabel")}</Label>
        <Select value={value} onValueChange={setValue} disabled={options === null}>
          <SelectTrigger id={`${id}-owner`} className="w-full">
            <SelectValue placeholder={t("chooseOwner")} />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value={NO_OWNER}>{t("unassigned")}</SelectItem>
            {(options ?? []).map((option) => (
              <SelectItem key={option.userId} value={option.userId}>
                {option.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-soft-ink">{t("help")}</p>
      </div>

      {error ? <Callout tone="danger">{error}</Callout> : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
          {t("cancel")}
        </Button>
        <Button type="submit" disabled={!canSave}>
          {pending ? t("saving") : t("save")}
        </Button>
      </DialogFooter>
    </form>
  );
}
