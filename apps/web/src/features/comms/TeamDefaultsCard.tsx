"use client";

import { useState } from "react";
import { BellIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { FormSection } from "@/components/ui/form-section";
import { useSafeAction } from "@/components/ui/use-safe-action";
import { toast } from "@/lib/notification-island/toast";

import { PreferenceGrid } from "./PreferenceGrid";
import { SchedulerWarning } from "./SchedulerWarning";
import { saveTeamNotificationDefaultsAction } from "./preference-actions";
import type { CategoryPreferences } from "./settings";
import type { TeamDefaults } from "./team-defaults";

/** Settings > Email: what a member gets for what they have not chosen themselves. */
export function TeamDefaultsCard({ initial }: { initial: TeamDefaults }) {
  const t = useTranslations("features.comms.teamDefaults");
  const [base, setBase] = useState<CategoryPreferences>(initial.categories);
  const [draft, setDraft] = useState<CategoryPreferences>(initial.categories);
  const [conflict, setConflict] = useState(false);

  const [, save, saving, failure] = useSafeAction(async (_: null, to: CategoryPreferences) => {
    const result = await saveTeamNotificationDefaultsAction({ from: base, to });
    setBase(result.categories);
    setDraft(result.categories);
    setConflict(!result.ok);
    if (result.ok) toast.success(t("saved"));
    return null;
  }, null);

  return (
    <FormSection
      id="team-notifications"
      icon={BellIcon}
      title={t("title")}
      description={t("description")}
      dirty={JSON.stringify(draft) !== JSON.stringify(base)}
      saving={saving}
      action={() => save(draft)}
      onDiscard={() => setDraft(base)}
      error={conflict ? t("conflict") : failure?.message}
    >
      <SchedulerWarning delivery={initial.delivery} />
      <PreferenceGrid
        value={draft}
        onChange={(next) => {
          setConflict(false);
          setDraft(next);
        }}
        options={initial.options}
        teamDefaults={{}}
        everScheduled={initial.delivery.everScheduled}
      />
      <p className="text-small text-soft-ink">{t("note")}</p>
      {Object.keys(draft).length > 0 ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setDraft({})}>
          {t("reset")}
        </Button>
      ) : null}
    </FormSection>
  );
}
