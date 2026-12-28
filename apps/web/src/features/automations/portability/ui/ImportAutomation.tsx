"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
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
import { toast } from "@/lib/notification-island/toast";

import { builderFieldClass } from "../../builder/field-styles";
import { importAutomationAction, previewImportAction } from "../actions";
import { MAX_FILE_BYTES, type ImportPreview, type Mapping, type PreviewRef } from "../types";
import { readText, stepTitle, type PortabilityT } from "./words";

export function ImportAutomation() {
  const t = useTranslations("features.automations.portability") as unknown as PortabilityT;
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        {t("import.open")}
      </Button>
      {open ? <ImportDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("features.automations.portability") as unknown as PortabilityT;
  const builder = useTranslations("labels.automations");
  const router = useRouter();
  const [content, setContent] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function choose(file: File | undefined) {
    setPreview(null);
    setError(null);
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setError(t("import.tooLarge"));
      return;
    }
    startTransition(async () => {
      const text = await file.text();
      const result = await previewImportAction(text);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setContent(text);
      setMapping(Object.fromEntries(result.data.refs.map((ref) => [ref.ref, ref.certain])));
      setPreview(result.data);
    });
  }

  function create() {
    startTransition(async () => {
      const result = await importAutomationAction(content, mapping);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success(t("import.done", { name: result.data.name }));
      router.push(`/dashboard/automations/${result.data.id}` as Route);
    });
  }

  const titles = new Map(preview?.steps.map((node) => [node.id, stepTitle(node, t, builder)]));
  const unfilled = preview
    ? new Set([
        ...preview.incompleteStepIds,
        ...preview.refs.filter((ref) => !mapping[ref.ref]).flatMap((ref) => ref.stepIds),
      ])
    : new Set<string>();

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent size="lg" className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("import.title")}</DialogTitle>
          <DialogDescription>{t("import.description")}</DialogDescription>
        </DialogHeader>
        <label className="block text-xs font-medium text-foreground">
          {t("import.file")}
          <input
            type="file"
            accept=".json,application/json"
            disabled={pending}
            onChange={(event) => choose(event.target.files?.[0])}
            className="mt-1 block w-full text-xs text-soft-ink"
          />
        </label>
        {error ? <Callout tone="danger">{error}</Callout> : null}
        {preview ? (
          <div className="min-w-0 space-y-4 break-words text-xs text-foreground">
            <div>
              <h3 className="text-sm font-semibold">{preview.name}</h3>
              {preview.description ? <p className="text-soft-ink">{readText(preview.description, t)}</p> : null}
            </div>
            <section>
              <h3 className="font-semibold">{t("import.steps")}</h3>
              <ol className="ml-4 mt-1 list-decimal space-y-0.5">
                {preview.steps.map((node) => (
                  <li key={node.id}>
                    {titles.get(node.id)}
                    {unfilled.has(node.id) ? <span className="ml-2 text-danger-rust">{t("import.incomplete")}</span> : null}
                  </li>
                ))}
              </ol>
            </section>
            {Object.keys(preview.limits).length ? (
              <section>
                <h3 className="font-semibold">{t("import.limits")}</h3>
                <p className="text-soft-ink">{t("import.limitsHelp")}</p>
                <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-3">
                  {Object.entries(preview.limits).map(([key, value]) => (
                    <div key={key} className="contents">
                      <dt>{t(`setting.${key}`)}</dt>
                      <dd className="text-right tabular-nums">{value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ) : null}
            {preview.destinations.length ? (
              <Callout tone="warning">
                {t("import.destinations")}
                <ul className="mt-1 break-all">
                  {preview.destinations.map((url, index) => (
                    <li key={index}>{readText(url, t)}</li>
                  ))}
                </ul>
              </Callout>
            ) : null}
            {preview.refs.length ? (
              <fieldset className="space-y-3">
                <legend className="font-semibold">{t("import.match")}</legend>
                <p className="text-soft-ink">{t("import.matchHelp")}</p>
                {preview.refs.map((ref) => (
                  <RefPicker
                    key={ref.ref}
                    item={ref}
                    value={mapping[ref.ref] ?? ""}
                    steps={ref.stepIds.map((id) => titles.get(id) ?? id).join(", ")}
                    onChange={(value) => setMapping((current) => ({ ...current, [ref.ref]: value || null }))}
                  />
                ))}
              </fieldset>
            ) : null}
            {unfilled.size ? <p role="status">{t("import.unfilled", { count: unfilled.size })}</p> : null}
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="button" onClick={create} disabled={!preview || pending}>
            {t("import.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RefPicker({
  item,
  value,
  steps,
  onChange,
}: {
  item: PreviewRef;
  value: string;
  steps: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations("features.automations.portability") as unknown as PortabilityT;
  const kinds = useTranslations("features.automations.ConditionPanel.stageKinds");
  const kind = (stage: string) => (kinds.has(stage) ? kinds(stage) : stage);
  const stageLike = item.resource === "stage" || item.resource === "stageName";
  const described = [
    item.label,
    item.role,
    item.stageKind ? kind(item.stageKind) : null,
    item.job,
  ].filter(Boolean);
  return (
    <label className="block">
      <span className="font-medium">
        {t(`what.${item.resource}`)}
        {described.length ? `: ${described.join(" · ")}` : ""}
      </span>
      <span className="block text-soft-ink">{t("import.usedBy", { steps })}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)} className={builderFieldClass({ className: "mt-1" })}>
        <option value="">{t("import.leave")}</option>
        {item.options.map((option) => (
          <option key={option.id} value={option.id}>
            {[option.label, stageLike && option.kind ? kind(option.kind) : null, option.hint].filter(Boolean).join(" · ")}
          </option>
        ))}
      </select>
    </label>
  );
}
