"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import Link from "next/link";
import { motion, useReducedMotion } from "motion/react";

import { authClient } from "@harly/auth/client";
import {
  completeOnboardingAction,
  saveOnboardingAvatarAction,
  saveOnboardingBrandingAction,
  saveUserRoleAction,
} from "@/features/onboarding/actions";
import { answerPortalQuestionAction, getPortalOverviewAction } from "@/features/portal-setup/actions";
import { PortalQuestion, PortalQuestionLoading } from "@/features/portal-setup/PortalQuestion";
import type { PortalChoice, PortalOverview } from "@/features/portal-setup/overview-model";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FileDropzone } from "@/components/ui/FileDropzone";
import { BuildingsIcon } from "@/components/ui/icons/settings";
import {
  CaretRightIcon,
  CheckIcon,
  DownloadDuotoneIcon,
  EnvelopeSimpleDuotoneIcon,
  GlobeIcon,
  MegaphoneDuotoneIcon,
  PaletteDuotoneIcon,
  RobotDuotoneIcon,
  SealCheckDuotoneIcon,
  UserCircleIcon,
  UsersThreeDuotoneIcon,
} from "@/components/ui/icons/phosphor";
import { cn, slugify } from "@/lib/utils";
import {
  OnboardingShell,
  StepField,
  StepHeading,
  StepStagger,
  type OnboardingStepMeta,
} from "./OnboardingShell";

const PINE = "#3f6212";

// Balanced accent palette with evergreen, cool, warm and neutral options.
const SWATCHES = [
  "#3f6212",
  "#0f766e",
  "#166534",
  "#2563eb",
  "#4f46e5",
  "#7c3aed",
  "#be123c",
  "#c2410c",
  "#a16207",
  "#1f2937",
];

export function OwnerOnboarding({
  userName,
  initialOrg,
  initialAvatar,
  aiConfigured = false,
  suggestedCompanyName,
  askPortal = false,
}: {
  userName: string;
  /** Set when the workspace already exists (created by setup or a resumed
   *  onboarding). Its name is never asked again. */
  initialOrg?: {
    id: string;
    name: string;
    slug: string;
    logo?: string | null;
    tagline?: string | null;
    primaryColor?: string | null;
  };
  initialAvatar?: string | null;
  /** Hides the "Connect AI" suggestion when a provider already works. */
  aiConfigured?: boolean;
  /** Name the operator gave at install (HARLY_ORG_NAME). When set, the company
   *  step is skipped and the workspace is created with it. */
  suggestedCompanyName?: string | null;
  /** Only the person setting the workspace up is asked, never in the demo. */
  askPortal?: boolean;
}) {
  const t = useTranslations("accessOwnerOnboarding");
  const tPortal = useTranslations("features.portalSetup");
  const router = useRouter();
  // Fixed on arrival: saving a step re-renders the page, which by then knows the
  // workspace, and dropping its step would shift the list under the index.
  const [has] = useState(() => ({ company: !initialOrg && !suggestedCompanyName, portal: askPortal }));
  const steps: OnboardingStepMeta[] = [
    ...(has.company ? [{key: "workspace", label: t("company"), desc: t("companyDesc"), icon: BuildingsIcon}] : []),
    {key: "branding", label: t("branding"), desc: t("brandingDesc"), icon: PaletteDuotoneIcon},
    ...(has.portal ? [{key: "portal", label: tPortal("stepLabel"), desc: tPortal("stepDesc"), icon: GlobeIcon}] : []),
    {key: "profile", label: t("you"), desc: t("youDesc"), icon: UserCircleIcon},
  ];
  const [step, setStep] = useState(0);
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState({ branding: false, profile: false });

  const [name, setName] = useState(initialOrg?.name ?? suggestedCompanyName?.trim() ?? "");
  const [orgId, setOrgId] = useState<string | null>(initialOrg?.id ?? null);

  const [logoUrl, setLogoUrl] = useState(initialOrg?.logo ?? "");
  const [tagline, setTagline] = useState(initialOrg?.tagline ?? "");
  const [color, setColor] = useState(initialOrg?.primaryColor ?? PINE);

  const [jobTitle, setJobTitle] = useState("");
  const [avatar, setAvatar] = useState(initialAvatar ?? "");

  const [portal, setPortal] = useState<PortalOverview | null>(null);
  const [portalChoice, setPortalChoice] = useState<PortalChoice | null>(null);
  const [portalFailed, setPortalFailed] = useState(false);

  const key = steps[step]?.key;
  const isLast = step === steps.length - 1;

  // Read on every visit to the step: another tab or Settings may have answered.
  const loadPortal = useCallback(
    () =>
      getPortalOverviewAction()
        .catch(() => null)
        .then((next) => {
          setPortal(next);
          setPortalFailed(!next);
        }),
    [],
  );
  useEffect(() => {
    if (key === "portal") void loadPortal();
  }, [key, loadPortal]);

  const choice = portalChoice ?? (portal?.answered ? "no" : "later");

  // Create the org as soon as the company step is confirmed (or skipped), so
  // later steps persist against it. The slug is derived silently from the name.
  // Harly is single-tenant: the careers board lives at the root.
  async function ensureWorkspace(): Promise<boolean> {
    if (orgId) return true;
    const trimmed = name.trim() || t("defaultWorkspaceName", { name: userName });
    const slug = slugify(trimmed) || "workspace";
    const response = await fetch("/api/setup/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: trimmed, slug }),
    });
    const created = (await response.json()) as { id?: string; error?: string };
    if (!response.ok || !created.id) {
      setError(created.error ?? t("createFailed"));
      return false;
    }
    setOrgId(created.id);
    setName(trimmed);
    await authClient.organization.setActive({ organizationId: created.id });
    return true;
  }

  // Persist the current step. Untouched steps write nothing, so the wizard
  // never overwrites values the install or an earlier visit already set.
  async function persistCurrent(): Promise<boolean> {
    if (key === "workspace") return ensureWorkspace();
    if (key === "branding") {
      const touched =
        logoUrl !== (initialOrg?.logo ?? "") ||
        tagline !== (initialOrg?.tagline ?? "") ||
        color !== (initialOrg?.primaryColor ?? PINE);
      if (!touched) return true;
      const res = await saveOnboardingBrandingAction({ logoUrl, tagline, primaryColor: color });
      if (!res.ok) { setError(res.error ?? t("brandingFailed")); return false; }
      setSaved((s) => ({ ...s, branding: true }));
    }
    if (key === "portal") {
      // Unread, on already, taken, or "later": there is nothing to write.
      if (!portal || portal.enabled || portal.takenByAnother || choice === "later") return true;
      const res = await answerPortalQuestionAction(choice);
      if (!res.ok) {
        setError(res.error);
        if (res.stale) await loadPortal();
        return false;
      }
      setPortal({ ...portal, answered: true, enabled: choice === "yes" });
    }
    if (key === "profile") {
      const title = jobTitle.trim();
      if (title) {
        const res = await saveUserRoleAction(title);
        if (!res.ok) { setError(res.error ?? t("titleFailed")); return false; }
      }
      if (avatar && avatar !== (initialAvatar ?? "")) {
        const res = await saveOnboardingAvatarAction(avatar);
        if (!res.ok) { setError(res.error ?? t("photoFailed")); return false; }
      }
      if (title || avatar !== (initialAvatar ?? "")) setSaved((s) => ({ ...s, profile: true }));
    }
    return true;
  }

  async function finish() {
    const res = await completeOnboardingAction();
    if (!res.ok) { setError(res.error ?? t("finishFailed")); return; }
    setDone(true);
  }

  function advance(save: boolean) {
    setError(null);
    startTransition(async () => {
      if (key === "workspace") {
        // The workspace itself is the one thing a later step needs.
        if (!(await ensureWorkspace())) return;
        setStep((s) => s + 1);
        return;
      }
      // Name already known (install or env): create the workspace silently.
      if (!(await ensureWorkspace())) return;
      if (save && !(await persistCurrent())) return;
      if (isLast) return finish();
      setStep((s) => s + 1);
    });
  }

  if (done) {
    return (
      <Launchpad
        workspaceName={name}
        brandingSaved={saved.branding}
        profileSaved={saved.profile}
        portalOn={Boolean(portal?.enabled)}
        emailMissing={Boolean(portal?.enabled && !portal.emailReady)}
        aiConfigured={aiConfigured}
        onEnter={() => { router.replace("/dashboard"); router.refresh(); }}
      />
    );
  }

  return (
    <OnboardingShell
      railTitle={t("railTitle")}
      railFootnote={t("railFootnote")}
      steps={steps}
      current={step}
      onJump={(i) => { if (i < step) { setStep(i); setError(null); } }}
      error={error}
      pending={pending}
      isLast={isLast}
      onBack={() => { setStep((s) => s - 1); setError(null); }}
      onNext={() => advance(true)}
      // "Decide later" is one of the portal step's own answers.
      onSkip={key === "portal" ? undefined : () => advance(false)}
      nextLabel={isLast ? t("finish") : t("continue")}
      minHeight="min-h-[28rem]"
    >
      {key === "workspace" && (
        <StepCompany userName={userName} name={name} onName={setName} locked={Boolean(orgId)} />
      )}
      {key === "branding" && (
        <StepBranding
          logoUrl={logoUrl}
          onLogo={setLogoUrl}
          tagline={tagline}
          onTagline={setTagline}
          color={color}
          onColor={setColor}
        />
      )}
      {key === "portal" && (
        <StepStagger>
          <StepField>
            <StepHeading title={tPortal("heading")} subtitle={tPortal("intro")} />
          </StepField>
          <StepField className="mt-6">
            {portal ? (
              <PortalQuestion overview={portal} choice={choice} onChoice={setPortalChoice} />
            ) : portalFailed ? (
              <div className="space-y-3 text-sm text-muted-foreground" role="alert">
                <p>{tPortal("loadFailed")}</p>
                <Button type="button" variant="outline" size="sm" onClick={() => void loadPortal()}>
                  {tPortal("retry")}
                </Button>
              </div>
            ) : (
              <PortalQuestionLoading />
            )}
          </StepField>
        </StepStagger>
      )}
      {key === "profile" && (
        <StepProfile
          jobTitle={jobTitle}
          onJobTitle={setJobTitle}
          avatar={avatar}
          onAvatar={setAvatar}
        />
      )}
    </OnboardingShell>
  );
}

function StepCompany({ userName, name, onName, locked }: { userName: string; name: string; onName: (v: string) => void; locked: boolean }) {
  const t = useTranslations("accessOwnerOnboarding");
  return (
    <StepStagger>
      <StepField>
        <StepHeading
          eyebrow={t("greeting", {name: userName})}
          title={t("companyQuestion")}
          subtitle={t("companyHelp")}
        />
      </StepField>
      <StepField className="mt-7 space-y-3">
        <Input
          autoFocus
          value={name}
          onChange={(e) => onName(e.target.value)}
          placeholder={t("companyPlaceholder")}
          className="h-11"
          disabled={locked}
          aria-label={t("companyName")}
        />
      </StepField>
    </StepStagger>
  );
}

function StepBranding({ logoUrl, onLogo, tagline, onTagline, color, onColor }: { logoUrl: string; onLogo: (v: string) => void; tagline: string; onTagline: (v: string) => void; color: string; onColor: (v: string) => void }) {
  const t = useTranslations("accessOwnerOnboarding");
  const isCustomColor = !SWATCHES.some((swatch) => swatch.toLowerCase() === color.toLowerCase());

  return (
    <StepStagger>
      <StepField>
        <StepHeading
          title={t("brandHeading")}
          subtitle={t("brandHelp")}
        />
      </StepField>
      <StepField className="mt-7 flex items-center gap-5">
        <FileDropzone
          value={logoUrl || null}
          onChange={(url) => onLogo(url ?? "")}
          variant="avatar"
          hint={t("logoHint")}
        />
        <div className="flex-1 space-y-1">
          <Label>{t("companyLogo")}</Label>
          <p className="text-xs text-muted-foreground">
            {t("logoHelp")}
          </p>
        </div>
      </StepField>
      <StepField className="mt-6 space-y-2">
        <Label htmlFor="ob-tagline">{t("tagline")}</Label>
        <Input
          id="ob-tagline"
          value={tagline}
          onChange={(e) => onTagline(e.target.value)}
          placeholder={t("taglinePlaceholder")}
          maxLength={120}
        />
      </StepField>
      <StepField className="mt-6 space-y-2">
        <Label>{t("accent")}</Label>
        <div className="flex flex-wrap items-center gap-2">
          {SWATCHES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onColor(s)}
              aria-label={t("useColor", {color: s})}
              className={cn(
                "size-8 rounded-full ring-2 ring-offset-2 ring-offset-card transition active:scale-95 motion-reduce:active:scale-100",
                color.toLowerCase() === s.toLowerCase() ? "ring-pine" : "ring-transparent",
              )}
              style={{ backgroundColor: s }}
              aria-pressed={color.toLowerCase() === s.toLowerCase()}
            />
          ))}
          <label
            className={cn(
              "relative flex h-8 shrink-0 cursor-pointer items-center gap-2 overflow-hidden rounded-full border bg-card px-2.5 text-xs font-medium text-foreground transition hover:border-ring/40 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30",
              isCustomColor && "border-ring ring-2 ring-ring/20",
            )}
            aria-label={t("customColor")}
          >
            <input
              type="color"
              value={color}
              onChange={(e) => onColor(e.target.value)}
              className="absolute inset-0 z-10 cursor-pointer opacity-0"
            />
            <span
              className="pointer-events-none size-4 rounded-full border border-black/10"
              style={{ backgroundColor: color }}
            />
            <PaletteDuotoneIcon className="pointer-events-none size-3.5 text-muted-foreground" />
            <span className="pointer-events-none">{t("custom")}</span>
          </label>
        </div>
      </StepField>
    </StepStagger>
  );
}

function StepProfile({ jobTitle, onJobTitle, avatar, onAvatar }: { jobTitle: string; onJobTitle: (v: string) => void; avatar: string; onAvatar: (v: string) => void }) {
  const t = useTranslations("accessOwnerOnboarding");
  return (
    <StepStagger>
      <StepField>
        <StepHeading
          title={t("profileHeading")}
          subtitle={t("profileHelp")}
        />
      </StepField>
      <StepField className="mt-7 flex items-center gap-5">
        <FileDropzone
          value={avatar || null}
          onChange={(url) => onAvatar(url ?? "")}
          variant="avatar"
          hint={t("photoHint")}
        />
        <div className="flex-1 space-y-1">
          <Label>{t("photo")}</Label>
          <p className="text-xs text-muted-foreground">
            {t("photoHelp")}
          </p>
        </div>
      </StepField>
      <StepField className="mt-6 space-y-2">
        <Label htmlFor="ob-title">{t("jobTitle")}</Label>
        <Input
          id="ob-title"
          value={jobTitle}
          onChange={(e) => onJobTitle(e.target.value)}
          placeholder={t("titlePlaceholder")}
          maxLength={80}
        />
      </StepField>
    </StepStagger>
  );
}

// ─── Launchpad (all set) ──────────────────────────────────────────────────────

function Launchpad({
  workspaceName,
  brandingSaved,
  profileSaved,
  portalOn,
  emailMissing,
  aiConfigured,
  onEnter,
}: {
  workspaceName: string;
  brandingSaved: boolean;
  profileSaved: boolean;
  portalOn: boolean;
  emailMissing: boolean;
  aiConfigured: boolean;
  onEnter: () => void;
}) {
  const t = useTranslations("accessOwnerOnboarding");
  const tPortal = useTranslations("features.portalSetup");
  const reduceMotion = useReducedMotion();
  // The first hour starts with a job. AI is offered last, only when it is not
  // configured, and is plainly optional.
  const nextSteps = useMemo(() => {
    const list: { icon: typeof MegaphoneDuotoneIcon; label: string; hint: string; href: Route; primary: boolean }[] = [
      { icon: MegaphoneDuotoneIcon, label: t("createJob"), hint: t("createJobHelp"), href: "/dashboard/jobs/new" as Route, primary: true },
      { icon: UsersThreeDuotoneIcon, label: t("invite"), hint: t("inviteHelp"), href: "/settings/members" as Route, primary: false },
      { icon: DownloadDuotoneIcon, label: t("import"), hint: t("importHelp"), href: "/dashboard/candidates" as Route, primary: false },
    ];
    if (emailMissing) {
      list.push({ icon: EnvelopeSimpleDuotoneIcon, label: tPortal("setUpEmail"), hint: tPortal("setUpEmailHelp"), href: "/settings/email" as Route, primary: false });
    }
    if (!aiConfigured) {
      list.push({ icon: RobotDuotoneIcon, label: t("connectAi"), hint: t("connectAiHelp"), href: "/settings/ai" as Route, primary: false });
    }
    return list;
  }, [aiConfigured, emailMissing, t, tPortal]);
  const doneItems = [
    t("workspaceCreated"),
    brandingSaved ? t("brandingSaved") : null,
    profileSaved ? t("profileSaved") : null,
    portalOn ? tPortal("onTitle") : null,
  ].filter(Boolean) as string[];

  return (
    <div className="w-full max-w-lg overflow-hidden rounded-3xl border border-border/70 bg-card p-6 text-center shadow-[0_12px_32px_-12px_rgba(31,41,38,0.12)] sm:p-8 lg:p-10">
      <motion.span
        initial={reduceMotion ? false : { scale: 0.6, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 320, damping: 18 }}
        className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-sage text-pine ring-1 ring-pine/10"
      >
        <SealCheckDuotoneIcon className="size-8" />
      </motion.span>
      <h2 className="mt-5 font-display text-2xl tracking-tight text-foreground">
        {t("ready", {workspace: workspaceName || t("workspace")})}
      </h2>
      <p className="mx-auto mt-2 max-w-sm text-sm text-muted-foreground">
        {t("readyHelp")}
      </p>

      <div className="mt-7 space-y-2 text-left">
        {doneItems.map((d) => (
          <div key={d} className="flex items-center gap-2.5 rounded-xl border border-pine/15 bg-sage/30 px-4 py-2.5">
            <CheckIcon className="size-4 text-pine" />
            <span className="text-sm font-medium text-foreground">{d}</span>
          </div>
        ))}
        {nextSteps.map((s) => {
          const Icon = s.icon;
          return (
            <Link key={s.label} href={s.href} className={cn("group flex items-center gap-3 rounded-xl border px-4 py-2.5 transition-colors hover:border-pine/30 hover:bg-muted/40", s.primary ? "border-pine/30 bg-sage/40" : "bg-card")}>
              <Icon className={cn("size-5 shrink-0", s.primary ? "text-pine" : "text-muted-foreground")} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-foreground">{s.label}</span>
                <span className="block text-xs text-muted-foreground">{s.hint}</span>
              </span>
              <CaretRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
            </Link>
          );
        })}
      </div>

      <Button className="mt-7 w-full" size="lg" onClick={onEnter}>
        {t("dashboard")}
      </Button>
    </div>
  );
}
