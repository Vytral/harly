"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/lib/notification-island/toast";

import { transferWorkflowOwnerAction } from "./actions";
import type { RunAsProblem } from "./run-as";

export type RunAsMember = { id: string; name: string };

/** Who an automation runs as, what is wrong with that, and the way to change it. */
export function RunAsLine({
  workflowId,
  workflowName,
  ownerId,
  members,
  problem,
}: {
  workflowId: string;
  workflowName: string;
  ownerId: string | null;
  members: RunAsMember[];
  problem?: RunAsProblem;
}) {
  const t = useTranslations("features.automations.RunAs");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const owner = members.find((member) => member.id === ownerId);

  function transfer() {
    startTransition(async () => {
      const result = await transferWorkflowOwnerAction(workflowId, chosen);
      if (!result.ok) {
        setError(result.error ?? t("failed"));
        return;
      }
      setOpen(false);
      toast.success(t("changed"));
      router.refresh();
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-3 text-xs">
      {problem ? (
        <span role="status" className="font-medium text-danger-rust">
          {t(problem === "gone" ? "gone" : "cannot")}
        </span>
      ) : (
        <span className="text-soft-ink">{owner ? t("runsAs", { name: owner.name }) : t("runsAsFormer")}</span>
      )}
      <button
        type="button"
        onClick={() => {
          setChosen("");
          setError(null);
          setOpen(true);
        }}
        className="rounded text-near-ink underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
      >
        {t("change")}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t("title", { name: workflowName })}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>
          <label className="block space-y-1 text-sm text-near-ink">
            <span>{t("member")}</span>
            <select
              value={chosen}
              onChange={(event) => setChosen(event.target.value)}
              className="w-full rounded-[var(--radius-btn)] border border-hairline bg-pure-snow px-3 py-2 text-sm text-near-ink outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
            >
              <option value="">{t("choose")}</option>
              {members
                .filter((member) => member.id !== ownerId)
                .map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
            </select>
          </label>
          {error ? (
            <p role="alert" className="text-sm text-danger-rust">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t("cancel")}
            </Button>
            <Button type="button" disabled={!chosen || pending} onClick={transfer}>
              {t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
