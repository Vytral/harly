"use client";

import { useState, useTransition } from "react";
import { toast } from "@/lib/notification-island/toast";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import { GithubIcon } from "@/components/ui/icons/GithubIcon";
import { LinkedinLogo } from "@/components/ui/icons/brands";
import { GlobeIcon, MapPinIcon, PhoneIcon, UserIcon } from "lucide-react";

type ProfileData = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  location: string | null;
  linkedinUrl: string | null;
  githubUrl: string | null;
  websiteUrl: string | null;
  headline: string | null;
};

function Field({
  label,
  id,
  children,
  hint,
}: {
  label: string;
  id?: string;
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <div className="space-y-1.5">
      <label
        htmlFor={id}
        className="block text-xs font-medium text-muted-foreground"
      >
        {label}
      </label>
      {children}
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

const inputClass = cn(
  "h-10 w-full rounded-lg border border-border",
  "bg-card px-3.5 text-sm text-foreground",
  "placeholder:text-muted-foreground",
  "outline-none focus:ring-2 focus:ring-ring focus:border-transparent",
  "transition-colors",
);

const readonlyClass = cn(
  "flex h-10 w-full items-center rounded-lg border border-border",
  "bg-muted px-3.5 text-sm text-muted-foreground",
  "cursor-not-allowed select-none",
);

export function PortalProfileForm({ profile }: { profile: ProfileData }) {
  const t = useTranslations("features.portal.portalProfileForm");
  const router = useRouter();
  const [form, setForm] = useState(profile);
  const [isPending, start] = useTransition();

  function set(key: keyof ProfileData, value: string) {
    setForm((prev) => ({ ...prev, [key]: value || null }));
  }

  function save(e: React.SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    start(async () => {
      const { updatePortalProfileAction } = await import("@/features/portal/profile-actions");
      const result = await updatePortalProfileAction(form);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(t("profileUpdated"));
      router.refresh();
    });
  }

  return (
    <form onSubmit={save} className="space-y-6">
      {/* Basic info */}
      <fieldset className="space-y-4">
        <legend className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
          {t("basicInfo")}
        </legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("firstName")} id="firstName">
            <input
              id="firstName"
              className={inputClass}
              value={form.firstName}
              onChange={(e) => set("firstName", e.target.value)}
              required
            />
          </Field>
          <Field label={t("lastName")} id="lastName">
            <input
              id="lastName"
              className={inputClass}
              value={form.lastName ?? ""}
              onChange={(e) => set("lastName", e.target.value)}
            />
          </Field>
        </div>

        <Field label={t("email")} hint={t("emailHint")}>
          <div className={readonlyClass}>{form.email}</div>
        </Field>

        <Field label={t("headline")} id="headline">
          <div className="relative">
            <div className="pointer-events-none absolute inset-y-0 left-3 flex items-center">
              <UserIcon className="size-4 text-muted-foreground" />
            </div>
            <input
              id="headline"
              className={cn(inputClass, "pl-9")}
              value={form.headline ?? ""}
              onChange={(e) => set("headline", e.target.value)}
              placeholder={t("headlinePlaceholder")}
            />
          </div>
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("phone")} id="phone">
            <div className="relative">
              <div className="pointer-events-none absolute inset-y-0 left-3 flex items-center">
                <PhoneIcon className="size-4 text-muted-foreground" />
              </div>
              <input
                id="phone"
                type="tel"
                className={cn(inputClass, "pl-9")}
                value={form.phone ?? ""}
                onChange={(e) => set("phone", e.target.value)}
                placeholder={t("phonePlaceholder")}
              />
            </div>
          </Field>
          <Field label={t("location")} id="location">
            <div className="relative">
              <div className="pointer-events-none absolute inset-y-0 left-3 flex items-center">
                <MapPinIcon className="size-4 text-muted-foreground" />
              </div>
              <input
                id="location"
                className={cn(inputClass, "pl-9")}
                value={form.location ?? ""}
                onChange={(e) => set("location", e.target.value)}
                placeholder={t("locationPlaceholder")}
              />
            </div>
          </Field>
        </div>
      </fieldset>

      <div className="h-px bg-border" />

      {/* Online profiles */}
      <fieldset className="space-y-4">
        <legend className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
          {t("onlineProfiles")}
        </legend>

        <Field label={t("linkedin")} id="linkedin">
          <div className="relative">
            <div className="pointer-events-none absolute inset-y-0 left-3 flex items-center">
              <LinkedinLogo className="size-4" />
            </div>
            <input
              id="linkedin"
              type="url"
              className={cn(inputClass, "pl-9")}
              value={form.linkedinUrl ?? ""}
              onChange={(e) => set("linkedinUrl", e.target.value)}
              placeholder="https://linkedin.com/in/yourprofile"
            />
          </div>
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("github")} id="github">
            <div className="relative">
              <div className="pointer-events-none absolute inset-y-0 left-3 flex items-center">
                <GithubIcon className="size-4 text-foreground" />
              </div>
              <input
                id="github"
                type="url"
                className={cn(inputClass, "pl-9")}
                value={form.githubUrl ?? ""}
                onChange={(e) => set("githubUrl", e.target.value)}
                placeholder="https://github.com/yourhandle"
              />
            </div>
          </Field>
          <Field label={t("website")} id="website">
            <div className="relative">
              <div className="pointer-events-none absolute inset-y-0 left-3 flex items-center">
                <GlobeIcon className="size-4 text-muted-foreground" />
              </div>
              <input
                id="website"
                type="url"
                className={cn(inputClass, "pl-9")}
                value={form.websiteUrl ?? ""}
                onChange={(e) => set("websiteUrl", e.target.value)}
                placeholder="https://yoursite.com"
              />
            </div>
          </Field>
        </div>
      </fieldset>

      <div className="flex justify-end pt-1">
        <button
          type="submit"
          disabled={isPending}
          className={cn(
            "rounded-lg bg-foreground px-5 py-2.5 text-sm font-semibold text-background",
            "transition-all duration-150 hover:bg-foreground/90",
            "active:scale-[0.97]",
            "disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100",
          )}
        >
          {isPending ? t("saving") : t("saveProfile")}
        </button>
      </div>
    </form>
  );
}
