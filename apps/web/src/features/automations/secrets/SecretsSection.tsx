"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { KeyRoundIcon, LoaderCircleIcon, PlusIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SecretInput } from "@/components/ui/secret-input";
import { SectionHeader } from "@/features/workspaces/settings-ui";
import { toast } from "@/lib/notification-island/toast";

import {
  createSecretAction,
  deleteSecretAction,
  previewSecretDeletionAction,
  replaceSecretValueAction,
  updateSecretAction,
} from "./actions";
import type { SecretSummary, SecretUsage } from "./data";
import { MAX_DESCRIPTION_LENGTH, MAX_VALUE_LENGTH, MIN_VALUE_LENGTH } from "./limits";

type Editing =
  | { mode: "create" }
  | { mode: "replace" | "edit"; secret: SecretSummary };

function UsageList({ usage }: { usage: SecretUsage[] }) {
  const t = useTranslations("features.automations.secrets");
  return (
    <ul className="max-h-40 space-y-1 overflow-y-auto text-[12.5px]">
      {usage.map((item) => (
        <li key={item.workflowId} className="[overflow-wrap:anywhere]">
          <span className="font-medium text-near-ink">{item.workflowName}</span>{" "}
          <span className="text-soft-ink">
            {item.published && item.draft
              ? t("usedInBoth")
              : item.published
                ? t("usedInPublished")
                : t("usedInDraft")}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function SecretsSection({
  secrets,
  encryptionAvailable,
}: {
  secrets: SecretSummary[];
  encryptionAvailable: boolean;
}) {
  const t = useTranslations("features.automations.secrets");
  const format = useFormatter();
  const router = useRouter();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [toDelete, setToDelete] = useState<
    { secret: SecretSummary; usage: SecretUsage[] } | null
  >(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function askDelete(secret: SecretSummary) {
    setLoadingId(secret.id);
    startTransition(async () => {
      const result = await previewSecretDeletionAction(secret.id);
      setLoadingId(null);
      if (!result.ok || !result.data) {
        toast.error(result.error ?? t("failed"));
        return;
      }
      setToDelete({ secret, usage: result.data });
    });
  }

  async function confirmDelete() {
    if (!toDelete) return;
    const result = await deleteSecretAction({
      id: toDelete.secret.id,
      expectedUpdatedAt: toDelete.secret.updatedAt,
      acknowledgedWorkflowIds: toDelete.usage.map((item) => item.workflowId),
    });
    if (!result.ok) {
      toast.error(result.error ?? t("failed"));
      router.refresh();
    } else {
      toast.success(t("deleted"));
      router.refresh();
    }
  }

  const addButton = (label: string) => (
    <Button onClick={() => setEditing({ mode: "create" })} disabled={!encryptionAvailable}>
      <PlusIcon className="size-4" /> {label}
    </Button>
  );

  return (
    <Card id="automation-secrets" className="scroll-mt-24 gap-5 p-6">
      <SectionHeader
        icon={KeyRoundIcon}
        title={t("title")}
        description={t("description")}
        action={secrets.length > 0 ? addButton(t("add")) : null}
      />

      {!encryptionAvailable ? <Callout tone="warning">{t("encryptionUnavailable")}</Callout> : null}

      {secrets.length === 0 ? (
        <EmptyState
          icon={KeyRoundIcon}
          title={t("emptyTitle")}
          description={t("emptyDescription", { example: "{{secrets.NAME}}" })}
          action={addButton(t("addFirst"))}
        />
      ) : (
        <ul className="space-y-3">
          {secrets.map((secret) => (
            <li key={secret.id} className="rounded-[var(--radius-inner)] bg-card-inset p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <code className="block font-mono text-[13px] font-medium text-near-ink [overflow-wrap:anywhere]">
                    {secret.name}
                  </code>
                  {secret.description ? (
                    <p className="text-[12.5px] text-soft-ink [overflow-wrap:anywhere]">
                      {secret.description}
                    </p>
                  ) : null}
                  <p className="text-[12px] text-soft-ink">
                    {t("meta", {
                      name: secret.createdByName ?? t("formerMember"),
                      date: format.dateTime(new Date(secret.updatedAt), {
                        dateStyle: "medium",
                        timeStyle: "short",
                      }),
                    })}
                  </p>
                  {secret.usedBy.length > 0 ? (
                    <UsageList usage={secret.usedBy} />
                  ) : (
                    <p className="text-[12px] text-soft-ink">{t("unused")}</p>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!encryptionAvailable}
                    aria-label={t("replaceLabel", { name: secret.name })}
                    onClick={() => setEditing({ mode: "replace", secret })}
                  >
                    {t("replace")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={t("editLabel", { name: secret.name })}
                    onClick={() => setEditing({ mode: "edit", secret })}
                  >
                    {t("edit")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={loadingId === secret.id}
                    aria-label={t("deleteLabel", { name: secret.name })}
                    onClick={() => askDelete(secret)}
                  >
                    {loadingId === secret.id ? (
                      <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" />
                    ) : null}
                    {t("delete")}
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent>
          {editing ? <SecretForm editing={editing} onDone={() => setEditing(null)} /> : null}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        tone="destructive"
        title={t("deleteTitle", { name: toDelete?.secret.name ?? "" })}
        description={
          toDelete && toDelete.usage.length > 0
            ? t("deleteInUse", { count: toDelete.usage.length })
            : t("deleteUnused")
        }
        confirmLabel={t("deleteConfirm")}
        onConfirm={confirmDelete}
      >
        {toDelete && toDelete.usage.length > 0 ? <UsageList usage={toDelete.usage} /> : null}
      </ConfirmDialog>
    </Card>
  );
}

/** The value field stays uncontrolled: it is never copied into React state. */
function SecretForm({ editing, onDone }: { editing: Editing; onDone: () => void }) {
  const t = useTranslations("features.automations.secrets");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const secret = editing.mode === "create" ? null : editing.secret;
  const nameLocked = editing.mode === "edit" && editing.secret.usedBy.length > 0;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (secret) {
      form.set("id", secret.id);
      form.set("expectedUpdatedAt", secret.updatedAt);
    }
    setError(null);
    startTransition(async () => {
      const result =
        editing.mode === "create"
          ? await createSecretAction(form)
          : editing.mode === "replace"
            ? await replaceSecretValueAction(form)
            : await updateSecretAction({
                id: editing.secret.id,
                expectedUpdatedAt: editing.secret.updatedAt,
                name: String(form.get("name") ?? editing.secret.name),
                description: String(form.get("description") ?? ""),
              });
      if (!result.ok) {
        setError(result.error ?? t("failed"));
        router.refresh();
        return;
      }
      toast.success(t("saved"));
      router.refresh();
      onDone();
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4" autoComplete="off">
      <DialogHeader>
        <DialogTitle>
          {editing.mode === "create"
            ? t("createTitle")
            : editing.mode === "replace"
              ? t("replaceTitle", { name: editing.secret.name })
              : t("editTitle", { name: editing.secret.name })}
        </DialogTitle>
        <DialogDescription>
          {editing.mode === "replace" ? t("replaceDescription") : t("formDescription")}
        </DialogDescription>
      </DialogHeader>

      {editing.mode !== "replace" ? (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="secret-name">{t("nameLabel")}</Label>
            <Input
              id="secret-name"
              name="name"
              required
              maxLength={128}
              pattern="[A-Za-z][A-Za-z0-9_\-]*"
              defaultValue={secret?.name ?? ""}
              readOnly={nameLocked}
              aria-describedby="secret-name-help"
              className="font-mono"
              autoCapitalize="off"
              spellCheck={false}
            />
            <p id="secret-name-help" className="text-[12px] text-soft-ink">
              {nameLocked ? t("nameLocked") : t("nameHelp")}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="secret-description">{t("descriptionLabel")}</Label>
            <Input
              id="secret-description"
              name="description"
              maxLength={MAX_DESCRIPTION_LENGTH}
              defaultValue={secret?.description ?? ""}
            />
          </div>
        </>
      ) : null}

      {editing.mode !== "edit" ? (
        <div className="space-y-1.5">
          <Label htmlFor="secret-value">{t("valueLabel")}</Label>
          <SecretInput
            id="secret-value"
            name="value"
            required
            minLength={MIN_VALUE_LENGTH}
            maxLength={MAX_VALUE_LENGTH}
            aria-describedby="secret-value-help"
          />
          <p id="secret-value-help" className="text-[12px] text-soft-ink">
            {t("valueHelp", { min: MIN_VALUE_LENGTH })}
          </p>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-[12.5px] text-danger-rust">
          {error}
        </p>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={pending}>
          {t("cancel")}
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? <LoaderCircleIcon className="size-4 animate-spin" aria-hidden="true" /> : null}
          {t("save")}
        </Button>
      </DialogFooter>
    </form>
  );
}
