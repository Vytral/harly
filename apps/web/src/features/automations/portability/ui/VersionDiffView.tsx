"use client";

import { useTranslations } from "next-intl";

import type { VersionDiff } from "../types";
import { settingLabel, settingValue, stepTitle, type PortabilityT } from "./words";

export function VersionDiffView({ diff }: { diff: VersionDiff }) {
  const t = useTranslations("features.automations.portability") as unknown as PortabilityT;
  const builder = useTranslations("labels.automations");
  const title = (node: VersionDiff["added"][number]) => stepTitle(node, t, builder);
  const same =
    !diff.added.length &&
    !diff.removed.length &&
    !diff.changed.length &&
    !diff.moved.length &&
    !diff.settings.length;
  const link = (places: VersionDiff["moved"][number]["before"]) =>
    places.length === 0
      ? t("diff.unconnected")
      : places
          .map((place) =>
            t("diff.after", {
              step: title(place.from),
              port: t.has(`port.${place.port}`) ? t(`port.${place.port}`) : place.port,
            }),
          )
          .join("; ");

  return (
    <div className="space-y-4 break-words text-xs text-foreground">
      <p role="status" className="font-medium">
        {same
          ? diff.layout.length
            ? t("diff.layoutOnly")
            : t("diff.same")
          : t("diff.summary", {
              added: diff.added.length,
              removed: diff.removed.length,
              changed: diff.changed.length,
              moved: diff.moved.length,
            })}
      </p>
      {diff.withheld ? <p className="text-soft-ink">{t("diff.withheld")}</p> : null}
      {diff.settings.length ? (
        <Section heading={t("diff.settingsHeading")}>
          {diff.settings.map((setting) => (
            <li key={setting.key}>
              {t("diff.change", {
                field: t(`setting.${setting.key}`),
                before: String(setting.before ?? t("diff.empty")),
                after: String(setting.after ?? t("diff.empty")),
              })}
            </li>
          ))}
        </Section>
      ) : null}
      {diff.added.length ? (
        <Section heading={t("diff.addedHeading")}>
          {diff.added.map((node) => (
            <li key={node.id}>{title(node)}</li>
          ))}
        </Section>
      ) : null}
      {diff.removed.length ? (
        <Section heading={t("diff.removedHeading")}>
          {diff.removed.map((node) => (
            <li key={node.id}>{title(node)}</li>
          ))}
        </Section>
      ) : null}
      {diff.changed.length ? (
        <Section heading={t("diff.changedHeading")}>
          {diff.changed.map(({ before, after, fields }) => (
            <li key={after.id}>
              <span className="font-medium">{title(after)}</span>
              <ul className="ml-4 mt-1 list-disc space-y-1 text-soft-ink">
                {fields.map((field) => (
                  <li key={field.key}>
                    {t("diff.change", {
                      field: settingLabel(after, field.key, t, builder),
                      before: settingValue(before, field.key, field.before, t, builder),
                      after: settingValue(after, field.key, field.after, t, builder),
                    })}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </Section>
      ) : null}
      {diff.moved.length ? (
        <Section heading={t("diff.movedHeading")}>
          {diff.moved.map(({ step, before, after }) => (
            <li key={step.id}>
              {t("diff.change", { field: title(step), before: link(before), after: link(after) })}
            </li>
          ))}
        </Section>
      ) : null}
      {diff.layout.length ? (
        <Section heading={t("diff.layoutHeading")}>
          {diff.layout.map((node) => (
            <li key={node.id}>{title(node)}</li>
          ))}
        </Section>
      ) : null}
    </div>
  );
}

function Section({ heading, children }: { heading: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-1 text-xs font-semibold text-foreground">{heading}</h3>
      <ul className="space-y-1.5">{children}</ul>
    </section>
  );
}
