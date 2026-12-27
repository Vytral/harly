"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { LoadingState } from "@/components/ui/loading-state";
import { useSafeTransition } from "@/components/ui/use-safe-transition";

import { copyCriteriaAction, listCopySourcesAction } from "./actions";
import { NativeSelect } from "./parts";

type Sources = Extract<Awaited<ReturnType<typeof listCopySourcesAction>>, { success: true }>["data"];
type Copied = Extract<Awaited<ReturnType<typeof copyCriteriaAction>>, { success: true }>["data"];

export function CopyDialog({
  jobId,
  replaces,
  onClose,
  onCopied,
}: {
  jobId: string;
  replaces: boolean;
  onClose: () => void;
  onCopied: (criteria: Copied) => void;
}) {
  const t = useTranslations("features.criteriaEditor.copy");
  const tLoading = useTranslations("features.criteriaEditor");
  const [sources, setSources] = useState<Sources | null>(null);
  const [chosen, setChosen] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start, failure] = useSafeTransition();

  useEffect(() => {
    let current = true;
    listCopySourcesAction(jobId)
      .then((result) => {
        if (!current) return;
        if (result.success) setSources(result.data);
        else setError(result.error);
      })
      .catch(() => current && setError(t("failed")));
    return () => {
      current = false;
    };
  }, [jobId, t]);

  const sourceJobId = chosen || sources?.[0]?.jobId;

  function copy() {
    if (!sourceJobId) return;
    start(async () => {
      const result = await copyCriteriaAction({ jobId, sourceJobId });
      if (result.success) onCopied(result.data);
      else setError(result.error);
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{replaces ? t("replaces") : t("description")}</DialogDescription>
        </DialogHeader>
        {sources === null && !error ? <LoadingState shape="rows" count={3} label={tLoading("loading")} /> : null}
        {sources?.length === 0 ? <p className="text-[13.5px] text-soft-ink">{t("none")}</p> : null}
        {sources && sources.length > 0 ? (
          <div className="space-y-1.5">
            <Label htmlFor="criteria-copy-source">{t("job")}</Label>
            <NativeSelect id="criteria-copy-source" value={sourceJobId} onChange={(event) => setChosen(event.target.value)}>
              {sources.map((source) => (
                <option key={source.jobId} value={source.jobId}>{t("option", { title: source.title, version: source.version })}</option>
              ))}
            </NativeSelect>
          </div>
        ) : null}
        {error || failure ? <p role="alert" className="text-[13px] text-danger-rust">{error ?? failure?.message}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>{t("cancel")}</Button>
          <Button type="button" onClick={copy} disabled={!sourceJobId || pending}>{t("confirm")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
