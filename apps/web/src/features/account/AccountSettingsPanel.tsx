"use client";

import Link from "next/link";
import type { Route } from "next";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  AtSign,
  Briefcase,
  Camera,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Globe,
  Languages,
  LogOut,
  Link2,
  LockKeyhole,
  MapPin,
  Mail,
  MonitorSmartphone,
  PencilLine,
  Phone,
  Tag,
  UserRound,
  XCircle,
} from "lucide-react";
import { toast } from "@/lib/notification-island/toast";
import { IconTile } from "@/components/ui/icon-tile";

import { authClient, signOut } from "@/lib/auth-client";
import { getImageFileValidationError } from "@/lib/storage-validation";
import {
  changeUsernameAction,
  checkUsernameAvailableAction,
  updateOwnProfileAction,
} from "@/features/people/actions";
import type { WeeklyAvailability } from "@harly/db";
import { AvatarCropDialog } from "@/components/ui/AvatarCropDialog";
import { GithubIcon } from "@/components/ui/icons/GithubIcon";
import { LinkedinLogo } from "@/components/ui/icons/brands";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { Badge } from "@/components/ui/badge";
import { DemoLockedNotice } from "@/features/demo/DemoLockedNotice";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { revokeMySessionAction, revokeOtherMySessionsAction, type SessionDevice } from "@/features/security/session-actions";
import { SaveError } from "@/components/ui/save-error";
import { useRegisterDirty } from "@/components/ui/form-section";
import { useSafeRequest, useSafeTransition } from "@/components/ui/use-safe-transition";
import { useViewerTimeZone } from "@/lib/date-hydration";

const WEEKDAYS: (keyof WeeklyAvailability)[] = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

function emptyWeek(): WeeklyAvailability {
  return {
    monday: [],
    tuesday: [],
    wednesday: [],
    thursday: [],
    friday: [],
    saturday: [],
    sunday: [],
  };
}

/** "09:00-17:00, 18:00-19:00" -> TimeRange[]; throws on malformed input. */
function parseDayRanges(text: string, t: Translator) {
  const trimmed = text.trim();
  if (!trimmed) return [];
  return trimmed.split(",").map((chunk) => {
    const [start, end] = chunk
      .trim()
      .split("-")
      .map((s) => s.trim());
    if (
      !/^\d{2}:\d{2}$/.test(start ?? "") ||
      !/^\d{2}:\d{2}$/.test(end ?? "")
    ) {
      throw new Error(t("invalidRange", { range: chunk.trim() }));
    }
    return { start, end };
  });
}

function formatDayRanges(ranges: { start: string; end: string }[]) {
  return ranges.map((r) => `${r.start}-${r.end}`).join(", ");
}

type Translator = ReturnType<typeof useTranslations>;

type AccountUser = {
  id: string;
  name: string;
  email: string;
  image: string | null;
  jobTitle: string | null;
  phone: string | null;
  location: string | null;
  bio: string | null;
  linkedinUrl: string | null;
  githubUrl: string | null;
  websiteUrl: string | null;
  username: string | null;
  timezone: string | null;
  specialties: string[] | null;
  languages: string[] | null;
  weeklyAvailability: WeeklyAvailability | null;
  capacityHoursPerWeek: number | null;
  createdAt?: Date;
};

function formatDate(
  date: Date | undefined,
  t: Translator,
  locale: string,
  timeZone: string | undefined,
) {
  if (!date) return t("notSet");
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    month: "long",
    year: "numeric",
  }).format(new Date(date));
}

function SectionCard({
  icon,
  title,
  description,
  action,
  children,
  className,
}: {
  /** The section's icon, in the soft tile before the title. */
  icon?: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const compact = !description;

  return (
    <Card className={cn("gap-0 py-0 overflow-hidden", className)}>
      <CardHeader
        className={cn(
          "border-b bg-muted/20 px-6",
          compact ? "flex items-center justify-between py-3.5" : "pt-4 !pb-3.5",
        )}
      >
        <div className="flex min-w-0 items-center gap-3">
          {icon ? <IconTile icon={icon} /> : null}
          <div className={cn("min-w-0", compact ? "flex items-center" : "space-y-1")}>
            <CardTitle className="text-base">{title}</CardTitle>
            {description ? (
              <CardDescription>{description}</CardDescription>
            ) : null}
          </div>
        </div>
        {action ? <CardAction>{action}</CardAction> : null}
      </CardHeader>
      <CardContent className={cn("px-6", compact ? "py-3" : "py-5")}>
        {children}
      </CardContent>
    </Card>
  );
}

function IconInput({
  icon: Icon,
  className,
  ...props
}: React.ComponentProps<typeof Input> & {
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground/60">
        <Icon className="size-4" />
      </span>
      <Input className={cn("pl-10", className)} {...props} />
    </div>
  );
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  icon: Icon,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  icon: React.ComponentType<{ className?: string }>;
}) {
  const [visible, setVisible] = useState(false);
  const t = useTranslations("features.account.accountSettingsPanel");

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground/60">
          <Icon className="size-4" />
        </span>
        <Input
          id={id}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="pl-10 pr-10"
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? t("hidePassword") : t("showPassword")}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground transition hover:text-foreground"
        >
          {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
    </div>
  );
}

function SocialLinkField({
  icon: Icon,
  label,
  placeholder,
  value,
  onChange,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground/50">
          <Icon className="size-4" />
        </span>
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="pl-10 text-sm"
        />
      </div>
    </div>
  );
}

function splitPersonName(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0] ?? "",
    lastName: parts.slice(1).join(" "),
  };
}

async function uploadImage(file: File | Blob, t: Translator): Promise<string> {
  const filename = file instanceof File ? file.name : "avatar.jpg";
  const presign = await fetch("/api/storage/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "image",
      filename,
      contentType: file.type || "image/jpeg",
      contentLength: file.size,
    }),
  });

  if (!presign.ok) throw new Error(t("uploadPrepareFailed"));

  const data = (await presign.json()) as {
    uploadUrl: string;
    fileUrl: string;
    key: string;
  };

  const put = await fetch(data.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": file.type || "image/jpeg" },
    body: file,
  });

  if (!put.ok) throw new Error(t("uploadRetryFailed"));
  return data.fileUrl;
}

export function AccountSettingsPanel({
  user,
  securitySlot,
  preferencesSlot,
  interviewSlot,
  notificationsSlot,
  sessions,
  demoLocked = false,
  defaultTab = "profile",
}: {
  user: AccountUser;
  securitySlot?: React.ReactNode;
  /** Interface and email language, shown in the Preferences tab. */
  preferencesSlot?: React.ReactNode;
  /** Interview hours, under the public profile. */
  interviewSlot?: React.ReactNode;
  /** The Notifications tab; emails link to `/account#notifications`. */
  notificationsSlot?: React.ReactNode;
  sessions: SessionDevice[];
  demoLocked?: boolean;
  defaultTab?: "profile" | "security";
}) {
  const viewerZone = useViewerTimeZone();
  const router = useRouter();
  const [tab, setTab] = useState<string>(defaultTab);
  useEffect(() => {
    const followHash = () => {
      if (window.location.hash === "#notifications") setTab("notifications");
    };
    followHash();
    window.addEventListener("hashchange", followHash);
    return () => window.removeEventListener("hashchange", followHash);
  }, []);
  function openTab(next: string) {
    setTab(next);
    const { pathname, search } = window.location;
    const hash = next === "notifications" ? "#notifications" : "";
    window.history.replaceState(window.history.state, "", `${pathname}${search}${hash}`);
  }
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const t = useTranslations("features.account.accountSettingsPanel");
  const tStorage = useTranslations("labels.storageValidation");
  const locale = useLocale();

  const initialName = splitPersonName(user.name);
  const [firstName, setFirstName] = useState(initialName.firstName);
  const [lastName, setLastName] = useState(initialName.lastName);
  const [image, setImage] = useState(user.image ?? "");
  const [jobTitle, setJobTitle] = useState(user.jobTitle ?? "");
  const [phone, setPhone] = useState(user.phone ?? "");
  const [location, setLocation] = useState(user.location ?? "");
  const [bio, setBio] = useState(user.bio ?? "");
  const [linkedinUrl, setLinkedinUrl] = useState(user.linkedinUrl ?? "");
  const [githubUrl, setGithubUrl] = useState(user.githubUrl ?? "");
  const [websiteUrl, setWebsiteUrl] = useState(user.websiteUrl ?? "");
  const [timezone, setTimezone] = useState(user.timezone ?? "");
  const [specialtiesText, setSpecialtiesText] = useState(
    (user.specialties ?? []).join(", "),
  );
  const [languagesText, setLanguagesText] = useState(
    (user.languages ?? []).join(", "),
  );
  const [capacity, setCapacity] = useState(
    user.capacityHoursPerWeek != null ? String(user.capacityHoursPerWeek) : "",
  );
  const [availabilityText, setAvailabilityText] = useState<
    Record<keyof WeeklyAvailability, string>
  >(() => {
    const week = user.weeklyAvailability ?? emptyWeek();
    return Object.fromEntries(
      WEEKDAYS.map((day) => [day, formatDayRanges(week[day] ?? [])]),
    ) as Record<keyof WeeklyAvailability, string>;
  });
  const [savingProfile, startProfile, profileFailure] = useSafeTransition();
  const [profileDirty, setProfileDirty] = useState(false);

  const [username, setUsername] = useState(user.username ?? "");
  const [usernameStatus, setUsernameStatus] = useState<
    "idle" | "checking" | "available" | "taken" | "invalid"
  >("idle");
  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [savingUsername, startUsername, usernameFailure] = useSafeTransition();

  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const [cropOpen, setCropOpen] = useState(false);

  const [newEmail, setNewEmail] = useState("");
  const [savingEmail, startEmail, emailFailure] = useSafeTransition();

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPassword, startPassword, passwordFailure] = useSafeTransition();

  const passwordsMismatch =
    confirmPassword.length > 0 && newPassword !== confirmPassword;
  const canSavePassword =
    currentPassword.length > 0 &&
    newPassword.length >= 8 &&
    newPassword === confirmPassword;

  const [signingOut, startSignOut] = useSafeRequest();

  const fullName = [firstName.trim(), lastName.trim()]
    .filter(Boolean)
    .join(" ");
  const displayName = fullName || user.name;

  useRegisterDirty(
    profileDirty ||
      username.trim() !== (user.username ?? "") ||
      newEmail !== "" ||
      currentPassword !== "" ||
      newPassword !== "",
  );

  function markDirty() {
    if (!profileDirty) setProfileDirty(true);
  }

  useEffect(() => {
    const trimmed = username.trim();
    if (!trimmed || trimmed === (user.username ?? "")) return;

    const handle = setTimeout(() => {
      setUsernameStatus("checking");
      checkUsernameAvailableAction(trimmed).then((result) => {
        if (result.available) {
          setUsernameStatus("available");
          setUsernameError(null);
        } else {
          setUsernameStatus(result.code === "taken" ? "taken" : "invalid");
          setUsernameError(result.error ?? null);
        }
      });
    }, 400);

    return () => clearTimeout(handle);
  }, [username, user.username]);

  function saveUsername() {
    startUsername(async () => {
      const result = await changeUsernameAction(username.trim());
      if (!result.success) {
        toast.error(result.error ?? t("usernameUpdateFailed"));
        return;
      }
      toast.success(t("usernameUpdated"));
      setUsernameStatus("idle");
      router.refresh();
    });
  }

  function buildProfilePayload() {
    let weeklyAvailability: WeeklyAvailability;
    try {
      weeklyAvailability = Object.fromEntries(
        WEEKDAYS.map((day) => [day, parseDayRanges(availabilityText[day], t)]),
      ) as WeeklyAvailability;
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : t("invalidAvailability"),
      );
      throw error;
    }

    return {
      name: displayName,
      image: image.trim() || null,
      jobTitle: jobTitle.trim() || null,
      phone: phone.trim() || null,
      location: location.trim() || null,
      bio: bio.trim() || null,
      linkedinUrl: linkedinUrl.trim() || null,
      githubUrl: githubUrl.trim() || null,
      websiteUrl: websiteUrl.trim() || null,
      timezone: timezone.trim() || null,
      specialties: specialtiesText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      languages: languagesText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      weeklyAvailability,
      capacityHoursPerWeek: capacity.trim() ? Number(capacity.trim()) : null,
    };
  }

  function saveProfile() {
    startProfile(async () => {
      let payload: ReturnType<typeof buildProfilePayload>;
      try {
        payload = buildProfilePayload();
      } catch {
        return;
      }

      const result = await updateOwnProfileAction(payload);

      if (!result.success) {
        toast.error(t("profileUpdateFailed"));
        return;
      }

      await authClient.updateUser({
        name: displayName,
        image: image.trim() || undefined,
      });

      toast.success(t("profileUpdated"));
      setProfileDirty(false);
      router.refresh();
    });
  }

  function handleAvatarFileSelect(file: File | null) {
    if (!file) return;
    const error = getImageFileValidationError(file, tStorage);
    if (error) {
      toast.error(error);
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    setCropSrc(objectUrl);
    setCropOpen(true);
  }

  function handleCropComplete(blob: Blob) {
    setCropOpen(false);
    startProfile(async () => {
      try {
        const url = await uploadImage(blob, t);
        setImage(url);
        let payload: ReturnType<typeof buildProfilePayload>;
        try {
          payload = { ...buildProfilePayload(), image: url };
        } catch {
          return;
        }
        const result = await updateOwnProfileAction(payload);

        if (!result.success) {
          toast.error(t("avatarUpdateFailed"));
          return;
        }

        await authClient.updateUser({
          name: displayName,
          image: url,
        });

        toast.success(t("avatarUpdated"));
        router.refresh();
      } catch {
        toast.error(t("uploadFailed"));
      } finally {
        if (cropSrc) URL.revokeObjectURL(cropSrc);
        setCropSrc(null);
      }
    });
  }

  function removeAvatar() {
    setImage("");
    startProfile(async () => {
      let payload: ReturnType<typeof buildProfilePayload>;
      try {
        payload = { ...buildProfilePayload(), image: null };
      } catch {
        return;
      }
      const result = await updateOwnProfileAction(payload);

      if (!result.success) {
        toast.error(t("avatarRemoveFailed"));
        return;
      }

      await authClient.updateUser({ name: displayName, image: undefined });
      toast.success(t("avatarRemoved"));
      router.refresh();
    });
  }

  function saveEmail() {
    const email = newEmail.trim();
    if (!email) return;
    startEmail(async () => {
      const result = await authClient.changeEmail({ newEmail: email });
      if (result.error) {
        toast.error(result.error.message ?? t("emailUpdateFailed"));
      } else {
        toast.success(t("emailUpdated"));
        setNewEmail("");
        router.refresh();
      }
    });
  }

  function savePassword() {
    if (!canSavePassword) {
      toast.error(t("passwordRequirements"));
      return;
    }
    startPassword(async () => {
      const result = await authClient.changePassword({
        currentPassword,
        newPassword,
        revokeOtherSessions: true,
      });
      if (result.error) {
        toast.error(result.error.message ?? t("passwordChangeFailed"));
      } else {
        toast.success(t("passwordChanged"));
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
      }
    });
  }

  function handleSignOut() {
    startSignOut(async () => {
      await signOut();
      router.replace("/login");
      router.refresh();
    });
  }

  function revokeSession(sessionId: string) {
    startSignOut(async () => {
      const result = await revokeMySessionAction(sessionId);
      if (!result.ok) {
        toast.error(result.error ?? t("sessionRevokeFailed"));
        return;
      }
      if (result.current) {
        await signOut();
        router.replace("/login");
        router.refresh();
      } else {
        toast.success(t("sessionRevoked"));
        router.refresh();
      }
    });
  }

  return (
    <div className="max-w-3xl space-y-8">
      {demoLocked ? (
        <DemoLockedNotice>
          {t("demoLocked")}
        </DemoLockedNotice>
      ) : null}
      {/* ─── Profile header ─── */}
      <div className="flex flex-col items-center gap-4 pt-2 sm:flex-row sm:items-center sm:gap-6">
        <div className="group relative shrink-0">
          <UserAvatar
            name={displayName}
            src={image || null}
            size="xl"
            className="ring-2 ring-border/50 ring-offset-2 ring-offset-background"
          />
          <button
            type="button"
            onClick={() => avatarInputRef.current?.click()}
            disabled={demoLocked || savingProfile}
            aria-label={t("changeAvatar")}
            className="absolute inset-0 flex items-center justify-center rounded-full bg-black/0 text-white/0 transition-all duration-150 ease-out hover:bg-black/40 hover:text-white/90 focus-visible:bg-black/40 focus-visible:text-white/90 focus-visible:outline-none active:scale-[0.97]"
          >
            <Camera className="size-5" />
          </button>
          {image && (
            <button
              type="button"
              onClick={removeAvatar}
              aria-label={t("removeAvatar")}
              className="absolute -right-1 -top-1 flex size-5 items-center justify-center rounded-full border bg-card text-muted-foreground shadow-sm transition-colors hover:bg-destructive/10 hover:text-destructive"
            >
              <span className="text-xs leading-none">×</span>
            </button>
          )}
          <input
            ref={avatarInputRef}
            type="file"
            // The button beside it is the control.
            tabIndex={-1}
            aria-hidden
            accept="image/png,image/jpeg,image/svg+xml,image/webp"
            className="sr-only"
            onChange={(e) => {
              handleAvatarFileSelect(e.target.files?.[0] ?? null);
              e.target.value = "";
            }}
          />
        </div>

        <div className="min-w-0 flex-1 text-center sm:text-left">
          <div className="flex flex-col items-center gap-1.5 sm:flex-row sm:items-center sm:gap-3">
            <h2 className="truncate text-xl font-semibold tracking-tight">
              {displayName}
            </h2>
            {user.jobTitle ? (
              <Badge variant="secondary" className="w-fit shrink-0">
                {user.jobTitle}
              </Badge>
            ) : null}
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground">{user.email}</p>
          <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground sm:justify-start">
            <span>{t("memberSince", { date: formatDate(user.createdAt, t, locale, viewerZone) })}</span>
          </div>
        </div>
      </div>

      <Tabs value={tab} onValueChange={openTab}>
        <TabsList className="h-auto! max-w-full flex-wrap justify-start [&>button]:h-7">
          <TabsTrigger value="profile">{t("tabProfile")}</TabsTrigger>
          {preferencesSlot ? <TabsTrigger value="preferences">{t("tabPreferences")}</TabsTrigger> : null}
          <TabsTrigger value="security">{t("tabSecurity")}</TabsTrigger>
          <TabsTrigger value="session">{t("tabSession")}</TabsTrigger>
          {notificationsSlot ? <TabsTrigger value="notifications">{t("tabNotifications")}</TabsTrigger> : null}
        </TabsList>

        {/* Kept mounted so unsaved choices survive a tab switch. */}
        {notificationsSlot ? (
          <TabsContent
            id="notifications"
            value="notifications"
            forceMount
            className="mt-6 scroll-mt-24 data-[state=inactive]:hidden"
          >
            {notificationsSlot}
          </TabsContent>
        ) : null}

        {/* ─── PROFILE TAB ─── */}
        {/* Kept mounted so unsaved interview hours survive a tab switch. */}
        <TabsContent value="profile" forceMount className="mt-6 space-y-6 data-[state=inactive]:hidden">
          <SectionCard
            icon={UserRound}
            title={t("personalInfoTitle")}
            description={t("personalInfoDescription")}
          >
            <div className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="acc-first-name">{t("firstName")}</Label>
                  <Input
                    id="acc-first-name"
                    value={firstName}
                    onChange={(e) => {
                      setFirstName(e.target.value);
                      markDirty();
                    }}
                    placeholder="Ada"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="acc-last-name">{t("lastName")}</Label>
                  <Input
                    id="acc-last-name"
                    value={lastName}
                    onChange={(e) => {
                      setLastName(e.target.value);
                      markDirty();
                    }}
                    placeholder="Lovelace"
                  />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="acc-job-title">{t("jobTitle")}</Label>
                  <IconInput
                    icon={UserRound}
                    id="acc-job-title"
                    value={jobTitle}
                    onChange={(e) => {
                      setJobTitle(e.target.value);
                      markDirty();
                    }}
                    placeholder={t("jobTitlePlaceholder")}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="acc-phone">{t("phone")}</Label>
                  <IconInput
                    icon={Phone}
                    id="acc-phone"
                    type="tel"
                    value={phone}
                    onChange={(e) => {
                      setPhone(e.target.value);
                      markDirty();
                    }}
                    placeholder="+1 (555) 123-4567"
                  />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="acc-location">{t("location")}</Label>
                  <IconInput
                    icon={MapPin}
                    id="acc-location"
                    value={location}
                    onChange={(e) => {
                      setLocation(e.target.value);
                      markDirty();
                    }}
                    placeholder="San Francisco, CA"
                  />
                </div>
              </div>
            </div>
          </SectionCard>

          <SectionCard
            icon={PencilLine}
            title={t("bio")}
            description={t("bioDescription")}
          >
            <Textarea
              id="acc-bio"
              value={bio}
              onChange={(e) => {
                setBio(e.target.value);
                markDirty();
              }}
              placeholder={t("bioPlaceholder")}
              className="min-h-[100px] resize-y"
            />
          </SectionCard>

          <SectionCard
            icon={Link2}
            title={t("linksTitle")}
            description={t("linksDescription")}
          >
            <div className="space-y-4">
              <SocialLinkField
                icon={LinkedinLogo}
                label="LinkedIn"
                placeholder="https://linkedin.com/in/username"
                value={linkedinUrl}
                onChange={(v) => {
                  setLinkedinUrl(v);
                  markDirty();
                }}
              />
              <SocialLinkField
                icon={GithubIcon}
                label="GitHub"
                placeholder="https://github.com/username"
                value={githubUrl}
                onChange={(v) => {
                  setGithubUrl(v);
                  markDirty();
                }}
              />
              <SocialLinkField
                icon={Globe}
                label={t("website")}
                placeholder="https://yoursite.com"
                value={websiteUrl}
                onChange={(v) => {
                  setWebsiteUrl(v);
                  markDirty();
                }}
              />
            </div>
          </SectionCard>

          <SectionCard
            icon={AtSign}
            title={t("usernameTitle")}
            description={t("usernameDescription")}
            action={
              <Button
                variant="outline"
                onClick={saveUsername}
                disabled={
                  savingUsername ||
                  usernameStatus !== "available" ||
                  username.trim() === (user.username ?? "")
                }
              >
                {savingUsername ? t("saving") : t("saveUsername")}
              </Button>
            }
          >
            <div className="space-y-2">
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground/60">
                  @
                </span>
                <Input
                  id="acc-username"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value.toLowerCase());
                    setUsernameStatus("idle");
                    setUsernameError(null);
                  }}
                  placeholder="ada-lovelace"
                  className="pl-7 pr-9"
                  aria-describedby="acc-username-hint"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2">
                  {usernameStatus === "available" && (
                    <CheckCircle2 className="size-4 text-emerald-600" />
                  )}
                  {(usernameStatus === "taken" ||
                    usernameStatus === "invalid") && (
                    <XCircle className="size-4 text-destructive" />
                  )}
                </span>
              </div>
              <p
                id="acc-username-hint"
                className={cn(
                  "text-xs",
                  usernameStatus === "taken" || usernameStatus === "invalid"
                    ? "text-destructive"
                    : "text-muted-foreground",
                )}
              >
                {usernameError ??
                  (user.username
                    ? t("yourProfile", { path: `/people/${user.username}` })
                    : t("pickUsername"))}
              </p>
              {user.username && (
                <Link
                  href={`/people/${user.username}` as Route}
                  className="inline-block text-xs text-primary hover:underline"
                >
                  {t("viewPublicProfile")}
                </Link>
              )}
            </div>
            <SaveError failure={usernameFailure} className="pt-3" />
          </SectionCard>

          <SectionCard
            icon={Briefcase}
            title={t("operationalTitle")}
            description={t("operationalDescription")}
          >
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="acc-timezone">{t("timezone")}</Label>
                  <IconInput
                    icon={Globe}
                    id="acc-timezone"
                    value={timezone}
                    onChange={(e) => {
                      setTimezone(e.target.value);
                      markDirty();
                    }}
                    placeholder="America/Sao_Paulo"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="acc-capacity">{t("capacity")}</Label>
                  <IconInput
                    icon={Clock}
                    id="acc-capacity"
                    type="number"
                    min={0}
                    max={168}
                    value={capacity}
                    onChange={(e) => {
                      setCapacity(e.target.value);
                      markDirty();
                    }}
                    placeholder="40"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="acc-specialties">{t("specialties")}</Label>
                <IconInput
                  icon={Tag}
                  id="acc-specialties"
                  value={specialtiesText}
                  onChange={(e) => {
                    setSpecialtiesText(e.target.value);
                    markDirty();
                  }}
                  placeholder={t("specialtiesPlaceholder")}
                />
                <p className="text-xs text-muted-foreground">
                  {t("commaSeparated")}
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="acc-languages">{t("languages")}</Label>
                <IconInput
                  icon={Languages}
                  id="acc-languages"
                  value={languagesText}
                  onChange={(e) => {
                    setLanguagesText(e.target.value);
                    markDirty();
                  }}
                  placeholder={t("languagesPlaceholder")}
                />
                <p className="text-xs text-muted-foreground">
                  {t("commaSeparated")}
                </p>
              </div>
            </div>
          </SectionCard>

          <SectionCard
            icon={Clock}
            title={t("availabilityTitle")}
            description={t("availabilityDescription")}
          >
            <div className="space-y-3">
              {WEEKDAYS.map((day) => (
                <div
                  key={day}
                  className="grid grid-cols-[3rem_1fr] items-center gap-3"
                >
                  <Label
                    htmlFor={`acc-avail-${day}`}
                    className="text-xs text-muted-foreground"
                  >
                    {t(`days.${day}`)}
                  </Label>
                  <Input
                    id={`acc-avail-${day}`}
                    value={availabilityText[day]}
                    onChange={(e) => {
                      setAvailabilityText((prev) => ({
                        ...prev,
                        [day]: e.target.value,
                      }));
                      markDirty();
                    }}
                    // Weekends start empty: most teams do not interview then.
                    placeholder={day === "saturday" || day === "sunday" ? t("availabilityOff") : "09:00-17:00"}
                    className="text-sm"
                  />
                </div>
              ))}
            </div>
          </SectionCard>

          {profileDirty ? (
            <div className="sticky bottom-[calc(1rem+var(--tabbar-offset,0px))] z-10 flex items-center justify-between rounded-xl border border-near-ink/30 bg-card px-5 py-3.5 shadow-[0_8px_24px_-12px_rgba(31,41,38,0.25)]">
              <p className="text-sm text-muted-foreground">
                {t("unsavedChanges")}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    const resetName = splitPersonName(user.name);
                    setFirstName(resetName.firstName);
                    setLastName(resetName.lastName);
                    setImage(user.image ?? "");
                    setJobTitle(user.jobTitle ?? "");
                    setPhone(user.phone ?? "");
                    setLocation(user.location ?? "");
                    setBio(user.bio ?? "");
                    setLinkedinUrl(user.linkedinUrl ?? "");
                    setGithubUrl(user.githubUrl ?? "");
                    setWebsiteUrl(user.websiteUrl ?? "");
                    setTimezone(user.timezone ?? "");
                    setSpecialtiesText((user.specialties ?? []).join(", "));
                    setLanguagesText((user.languages ?? []).join(", "));
                    setCapacity(
                      user.capacityHoursPerWeek != null
                        ? String(user.capacityHoursPerWeek)
                        : "",
                    );
                    const week = user.weeklyAvailability ?? emptyWeek();
                    setAvailabilityText(
                      Object.fromEntries(
                        WEEKDAYS.map((day) => [
                          day,
                          formatDayRanges(week[day] ?? []),
                        ]),
                      ) as Record<keyof WeeklyAvailability, string>,
                    );
                    setProfileDirty(false);
                  }}
                  disabled={demoLocked || savingProfile}
                >
                  {t("discard")}
                </Button>
                <Button
                  size="sm"
                  onClick={saveProfile}
                  disabled={demoLocked || savingProfile}
                >
                  <PencilLine className="size-4" />
                  {savingProfile ? t("saving") : t("saveProfile")}
                </Button>
              </div>
              <SaveError failure={profileFailure} className="w-full pt-2" />
            </div>
          ) : null}
          {interviewSlot}
        </TabsContent>

        {/* ─── SECURITY TAB ─── */}
        {preferencesSlot ? (
          <TabsContent value="preferences" className="mt-6 space-y-6">
            {preferencesSlot}
          </TabsContent>
        ) : null}

        <TabsContent value="security" className="mt-6 space-y-6">
          <SectionCard
            icon={Mail}
            title={t("emailTitle")}
            description={t("emailDescription")}
            action={
              <Button
                variant="outline"
                onClick={saveEmail}
                disabled={demoLocked || savingEmail || !newEmail.trim()}
              >
                {savingEmail ? t("updating") : t("updateEmail")}
              </Button>
            }
          >
            <div className="space-y-4">
              <div className="flex items-center gap-3 rounded-lg border bg-muted/30 px-4 py-3">
                <AtSign className="size-4 shrink-0 text-muted-foreground" />
                <span className="flex-1 text-sm font-medium">{user.email}</span>
                <Badge variant="secondary" className="shrink-0">
                  {t("currentBadge")}
                </Badge>
              </div>
              <div className="space-y-2">
                <Label htmlFor="acc-email">{t("newEmail")}</Label>
                <IconInput
                  icon={Mail}
                  id="acc-email"
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="you@company.com"
                />
              </div>
            </div>
            <SaveError failure={emailFailure} className="pt-3" />
          </SectionCard>

          <SectionCard
            icon={LockKeyhole}
            title={t("passwordTitle")}
            description={t("passwordDescription")}
            action={
              <Button
                variant="outline"
                onClick={savePassword}
                disabled={demoLocked || savingPassword || !canSavePassword}
              >
                {savingPassword ? t("saving") : t("changePassword")}
              </Button>
            }
          >
            <div className="space-y-4">
              <PasswordField
                id="acc-current"
                label={t("currentPassword")}
                value={currentPassword}
                onChange={setCurrentPassword}
                autoComplete="current-password"
                icon={LockKeyhole}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <PasswordField
                  id="acc-new"
                  label={t("newPassword")}
                  value={newPassword}
                  onChange={setNewPassword}
                  autoComplete="new-password"
                  icon={LockKeyhole}
                />
                <PasswordField
                  id="acc-confirm"
                  label={t("confirmPassword")}
                  value={confirmPassword}
                  onChange={setConfirmPassword}
                  autoComplete="new-password"
                  icon={LockKeyhole}
                />
              </div>
              <p
                className={cn(
                  "text-xs",
                  passwordsMismatch
                    ? "text-destructive"
                    : "text-muted-foreground",
                )}
              >
                {passwordsMismatch
                  ? t("passwordMismatch")
                  : t("passwordHint")}
              </p>
            </div>
            <SaveError failure={passwordFailure} className="pt-3" />
          </SectionCard>

          {securitySlot}
        </TabsContent>

        {/* ─── SESSION TAB ─── */}
        <TabsContent value="session" className="mt-6 space-y-6">
          <SectionCard icon={MonitorSmartphone} title={t("activeSessions")}>
            <div className="space-y-3">
              {sessions.map((item) => (
                <div key={item.id} className="flex items-center gap-3 rounded-lg border bg-muted/20 px-4 py-3">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Globe className="size-4" /></span>
                  <div className="min-w-0 flex-1"><p className="text-sm font-medium">{item.current ? t("currentBrowser") : t("otherDevice")}</p><p className="truncate text-xs text-muted-foreground">{item.userAgent ?? t("unknownBrowser")}{item.ipAddress ? ` · ${item.ipAddress}` : ""}</p><p className="text-[11px] text-muted-foreground">{t("lastActive", { date: item.updatedAt.toLocaleString(locale, { timeZone: viewerZone }) })}</p></div>
                  {item.current ? <Badge variant="secondary" className="shrink-0">{t("thisDevice")}</Badge> : <Button type="button" size="sm" variant="outline" onClick={() => revokeSession(item.id)}>{t("revoke")}</Button>}
                </div>
              ))}
              <p className="text-xs text-muted-foreground">
                {t("signOutEverywhereHint")}
              </p>
              {sessions.some((item) => !item.current) ? <Button type="button" variant="outline" onClick={() => startSignOut(async () => { const result = await revokeOtherMySessionsAction(); if (result.ok) { toast.success(t("otherSessionsRevoked")); router.refresh(); } })}>{t("signOutEverywhereElse")}</Button> : null}
            </div>
          </SectionCard>

          <Card className="overflow-hidden border-destructive/20 gap-0 py-0">
            <CardHeader className="border-b border-destructive/10 bg-destructive/[0.03] px-6 py-3">
              <CardTitle className="flex items-center gap-2 text-base text-destructive">
                <LogOut className="size-4" />
                {t("dangerTitle")}
              </CardTitle>
              <CardDescription>
                {t("dangerDescription")}
              </CardDescription>
            </CardHeader>
            <CardContent className="px-6 py-3">
              <div className="flex items-center justify-between gap-4">
                <p className="text-sm text-muted-foreground">
                  {t("signInAgain")}
                </p>
                <Button
                  variant="outline"
                  className="shrink-0 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={handleSignOut}
                  disabled={signingOut}
                >
                  <LogOut className="size-4" />
                  {signingOut ? t("signingOut") : t("signOut")}
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <AvatarCropDialog
        open={cropOpen}
        onOpenChange={setCropOpen}
        imageSrc={cropSrc}
        onCropComplete={handleCropComplete}
      />
    </div>
  );
}
