"use client";

import { useTranslations } from "next-intl";

import { Callout } from "@/components/ui/callout";

import { confirmationSignsIn, firstEntryWithoutEmail, type PortalOverview } from "./overview-model";

/** What a yes means here: what candidates get, what the team does, what it needs. */
export function PortalFacts({ overview, inSettings = false }: { overview: PortalOverview; inSettings?: boolean }) {
  const t = useTranslations("features.portalSetup");
  const tMethods = useTranslations("features.workspaces.portalAuthMethodsSection");
  const { emailReady, methods, messages, withdraw, showStatus } = overview;

  const off = [messages ? null : t("offMessages"), withdraw ? null : t("offWithdraw")].filter(Boolean);
  const candidates = [
    showStatus ? t("getStatus") : t("getApplications"),
    t("getSelfService"),
    confirmationSignsIn(overview) ? t("getEmailLink") : null,
    messages ? t("getMessages") : null,
    withdraw ? t("getWithdraw") : null,
  ];
  const team = [
    messages ? t("teamMessages") : null,
    withdraw ? t("teamWithdraw") : null,
    showStatus ? t("teamStages") : null,
    t("teamPrivacy"),
  ];
  const entry = firstEntryWithoutEmail(methods);

  return (
    <div className="space-y-4 text-sm">
      <FactList title={t("candidatesTitle")} items={candidates} />
      <FactList title={t("teamTitle")} items={team} />
      <div>
        <h3 className="font-medium text-foreground">{t("needsTitle")}</h3>
        <dl className="mt-1 space-y-1 text-muted-foreground">
          <div>
            <dt className="inline">{t("signIn")} </dt>
            <dd className="inline text-foreground">
              {methods.map((key) => tMethods(`methods.${key}.title`)).join(" · ")}
            </dd>
          </div>
          <div>
            <dt className="inline">{t("address")} </dt>
            <dd className="inline break-all font-mono text-xs text-foreground">{overview.address}</dd>
          </div>
          <div>{t("oneWorkspace")}</div>
          {emailReady ? <div>{t("emailReady")}</div> : null}
        </dl>
      </div>
      {emailReady ? null : (
        <Callout tone="warning" title={t("noEmailTitle")}>
          <p>{t("noEmailLoses")}</p>
          <p>{t(entry === "access_code" ? "noEmailAccessCode" : entry === "provider" ? "noEmailProvider" : "noEmailNoWayIn")}</p>
          {messages ? <p>{t("noEmailReplies")}</p> : null}
        </Callout>
      )}
      {overview.addressIsLocal ? <Callout tone="warning">{t("localAddress")}</Callout> : null}
      {off.length > 0 ? (
        <p className="text-xs text-muted-foreground">{t(inSettings ? "offNoteSettings" : "offNote", { features: off.join(", ") })}</p>
      ) : null}
    </div>
  );
}

function FactList({ title, items }: { title: string; items: (string | null)[] }) {
  return (
    <div>
      <h3 className="font-medium text-foreground">{title}</h3>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
        {items.filter(Boolean).map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}
