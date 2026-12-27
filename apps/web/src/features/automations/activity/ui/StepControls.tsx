"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { toast } from "@/lib/notification-island/toast";

import { reassignRunApprovalAction, resolveRunApprovalAction, resolveRunUncertainAction } from "../../actions";
import { BuilderSelect } from "../../builder/inspector/BuilderSelect";

type Props = { runId: string; nodeId: string; onDone(): void };

export function ApprovalControls({
  runId,
  nodeId,
  onDone,
  members,
  eligibleIds,
}: Props & { members: { id: string; name: string }[]; eligibleIds: string[] }) {
  const t = useTranslations("features.automations.runsTimeline");
  const [pending, startTransition] = useTransition();
  const [selected, setSelected] = useState(() => eligibleIds.filter((id) => members.some((m) => m.id === id)));

  function decide(decision: "approved" | "rejected") {
    startTransition(async () => {
      const result = await resolveRunApprovalAction({ runId, nodeId, decision });
      if (!result.ok) return void toast.error(result.error);
      onDone();
    });
  }

  return (
    <div className="mt-2 space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={pending} onClick={() => decide("approved")}>
          {t("approve")}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => decide("rejected")}>
          {t("reject")}
        </Button>
      </div>
      {members.length > 0 ? (
        <fieldset className="space-y-1">
          <legend className="text-xs font-medium text-near-ink">{t("reassignApproval")}</legend>
          <div className="max-h-32 overflow-y-auto">
            {members.map((member) => (
              <label key={member.id} className="flex items-center gap-2 py-0.5 text-small text-near-ink">
                <input
                  type="checkbox"
                  className="accent-current"
                  checked={selected.includes(member.id)}
                  disabled={pending}
                  onChange={(event) =>
                    setSelected((current) =>
                      event.target.checked ? [...current, member.id] : current.filter((id) => id !== member.id),
                    )
                  }
                />
                {member.name}
              </label>
            ))}
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending || selected.length === 0}
            onClick={() =>
              startTransition(async () => {
                const result = await reassignRunApprovalAction({ runId, nodeId, actorIds: selected });
                if (!result.ok) return void toast.error(result.error ?? t("reassignFailed"));
                toast.success(t("reassigned"));
                onDone();
              })
            }
          >
            {t("reassign")}
          </Button>
        </fieldset>
      ) : null}
    </div>
  );
}

/** Records what really happened to an uncertain step. Nothing is sent again. */
export function UncertainControls({ runId, nodeId, onDone }: Props) {
  const [open, setOpen] = useState(false);
  const [decision, setDecision] = useState<"succeeded" | "failed">("succeeded");
  const [note, setNote] = useState("");
  const [providerRef, setProviderRef] = useState("");
  const [outputJson, setOutputJson] = useState("");
  const [pending, startTransition] = useTransition();
  const t = useTranslations("features.automations.runsTimeline");
  const field = "rounded-md border border-border bg-warm-paper px-2 py-1 text-base text-foreground sm:text-xs";

  if (!open) {
    return (
      <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => setOpen(true)}>
        {t("reconcile")}
      </Button>
    );
  }

  function record() {
    if (note.trim().length < 3) return void toast.error(t("noteTooShort"));
    startTransition(async () => {
      const result = await resolveRunUncertainAction({
        runId,
        nodeId,
        decision,
        note,
        providerRef,
        outputJson: decision === "succeeded" ? outputJson : undefined,
      });
      if (!result.ok) return void toast.error(result.error ?? t("reconcileFailed"));
      toast.success(t("reconciled"));
      onDone();
    });
  }

  return (
    <div className="mt-2 rounded-lg border border-hairline p-3 text-xs">
      <p className="font-medium text-foreground">{t("unknownOutcome")}</p>
      <p className="mt-0.5 text-soft-ink">{t("unknownOutcomeHelp")}</p>
      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-soft-ink">
          {t("result")}
          <BuilderSelect
            value={decision}
            onChange={(event) => setDecision(event.target.value as "succeeded" | "failed")}
            disabled={pending}
            className={field}
          >
            <option value="succeeded">{t("providerConfirmsSuccess")}</option>
            <option value="failed">{t("providerConfirmsFailure")}</option>
          </BuilderSelect>
        </label>
        <label className="grid gap-1 text-soft-ink">
          {t("providerReference")}
          <input
            value={providerRef}
            onChange={(event) => setProviderRef(event.target.value)}
            disabled={pending}
            placeholder={t("providerReferencePlaceholder")}
            maxLength={300}
            className={field}
          />
        </label>
      </div>
      <label className="mt-2 grid gap-1 text-soft-ink">
        {t("reconciliationNote")}
        <textarea
          value={note}
          onChange={(event) => setNote(event.target.value)}
          disabled={pending}
          required
          maxLength={1_000}
          rows={2}
          placeholder={t("reconciliationNotePlaceholder")}
          className={field}
        />
      </label>
      {decision === "succeeded" ? (
        <label className="mt-2 grid gap-1 text-soft-ink">
          {t("outputJson")}
          <textarea
            value={outputJson}
            onChange={(event) => setOutputJson(event.target.value)}
            disabled={pending}
            rows={2}
            placeholder='{"providerId":"…"}'
            className={`${field} font-mono`}
          />
        </label>
      ) : null}
      <div className="mt-2 flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setOpen(false)}>
          {t("cancel")}
        </Button>
        <Button type="button" size="sm" disabled={pending} onClick={record}>
          {pending ? t("saving") : t("recordAndResume")}
        </Button>
      </div>
    </div>
  );
}
