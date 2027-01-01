"use client";

import { SidePanel, SidePanelClose } from "@/components/ui/side-panel";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useOpenFromQuery } from "@/components/dashboard/use-open-from-query";
import { UserPlus } from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import { attachCandidateFile, createCandidate } from "@/features/candidates/actions";
import { uploadCandidateResume } from "@/features/candidates/resume-upload-client";
import { getResumeFileValidationError } from "@/lib/storage-validation";
import { Callout } from "@/components/ui/callout";
import type { ImportJobOption } from "@/features/imports/ui/SourceSetup";
import type { WorkspaceMemberOption } from "@/features/jobs/hiring-team-data";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

const NO_JOB = "__none__";

export function AddCandidateDrawer({
  workspaceId,
  jobs,
  members,
  currentUserId,
}: {
  workspaceId: string;
  jobs: Array<ImportJobOption & { status?: string }>;
  members: WorkspaceMemberOption[];
  currentUserId: string;
}) {
  const t = useTranslations("candidates.addCandidate");
  const tStorage = useTranslations("labels.storageValidation");
  const router = useRouter();
  // `?new=1` (header "+" menu) opens the drawer on arrival.
  const [open, setOpen] = useOpenFromQuery("new");
  const [isPending, startTransition] = useTransition();
  const [referring, setReferring] = useState(false);
  const [jobId, setJobId] = useState(NO_JOB);
  const [referredById, setReferredById] = useState(currentUserId);
  const [featured, setFeatured] = useState(false);
  const [applyJobId, setApplyJobId] = useState(NO_JOB);
  const [resume, setResume] = useState<File | null>(null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  // Set when the email belongs to a candidate in the trash: offer to restore.
  const [trashedMatch, setTrashedMatch] = useState<string | null>(null);
  const openJobs = jobs.filter((job) => !("status" in job) || job.status === "open");

  const [touched, setTouched] = useState(false);
  const dirty = touched || referring || resume !== null || applyJobId !== NO_JOB;

  function reset() {
    setTouched(false);
    setReferring(false);
    setJobId(NO_JOB);
    setReferredById(currentUserId);
    setFeatured(false);
    setApplyJobId(NO_JOB);
    setResume(null);
    setResumeError(null);
    setTrashedMatch(null);
  }

  function submit(formData: FormData, restoreExisting = false) {
    if (resume) {
      const invalid = getResumeFileValidationError(resume, tStorage);
      if (invalid) {
        setResumeError(invalid);
        return;
      }
    }
    setResumeError(null);
    startTransition(async () => {
      const result = await createCandidate({
        workspaceId,
        firstName: String(formData.get("firstName") ?? ""),
        lastName: String(formData.get("lastName") ?? ""),
        email: String(formData.get("email") ?? ""),
        phone: String(formData.get("phone") ?? ""),
        address: String(formData.get("address") ?? ""),
        headline: String(formData.get("headline") ?? ""),
        linkedinUrl: String(formData.get("linkedinUrl") ?? ""),
        githubUrl: String(formData.get("githubUrl") ?? ""),
        websiteUrl: String(formData.get("websiteUrl") ?? ""),
        referral: referring
          ? {
              jobId: jobId === NO_JOB ? null : jobId,
              referredById,
              note: String(formData.get("referralNote") ?? ""),
              featured,
            }
          : undefined,
        applyToJobId: applyJobId === NO_JOB ? undefined : applyJobId,
        restoreExisting,
      });
      if (!result.success) {
        if (result.code === "candidateInTrash" && result.existingCandidateId) {
          setTrashedMatch(result.existingCandidateId);
          return;
        }
        toast.error(result.error ?? t("createError"));
        return;
      }
      toast.success(result.restored ? t("restoredAndAdded") : t("added"));
      if (resume && result.candidateId) {
        try {
          const uploaded = await uploadCandidateResume(resume);
          const attached = await attachCandidateFile({
            candidateId: result.candidateId,
            workspaceId,
            ...uploaded,
          });
          if (!attached.success) toast.warning(t("resumeNotSaved"));
        } catch {
          toast.warning(t("resumeNotSaved"));
        }
      }
      setOpen(false);
      reset();
      router.refresh();
    });
  }

  function restoreAndRetry(form: HTMLFormElement) {
    submit(new FormData(form), true);
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
      trigger={
        <Button>
          <UserPlus className="size-4" />
          {t("title")}
        </Button>
      }
      dirty={dirty}
      busy={isPending}
        title={t("title")}
        description={t("description")}
        footer={
          <>
            <SidePanelClose>
              <Button variant="outline" disabled={isPending}>
                {t("cancel")}
              </Button>
            </SidePanelClose>
            <Button type="submit" form="add-candidate-form" disabled={isPending}>
              {isPending ? t("adding") : t("title")}
            </Button>
          </>
        }
    >
        <form
          id="add-candidate-form"
          className="space-y-4"
          action={(formData) => submit(formData)}
          onChange={() => {
            setTouched(true);
            setTrashedMatch(null);
          }}
        >
          {trashedMatch ? (
            <Callout tone="warning">
              <span className="block">{t("inTrash")}</span>
              <span className="mt-2 flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={isPending}
                  onClick={(event) => {
                    const form = event.currentTarget.closest("form");
                    if (form) restoreAndRetry(form);
                  }}
                >
                  {t("restoreAndContinue")}
                </Button>
              </span>
            </Callout>
          ) : null}
          <div className="grid grid-cols-2 gap-3">
            <Field name="firstName" label={t("firstName")} required />
            <Field name="lastName" label={t("lastName")} required />
          </div>
          <Field name="email" label={t("email")} type="email" required />
          <Field name="headline" label={t("headline")} />
          <div className="grid grid-cols-2 gap-3">
            <Field name="phone" label={t("phone")} />
            <Field name="address" label={t("address")} />
          </div>
          <Field name="linkedinUrl" label="LinkedIn" type="url" placeholder="https://linkedin.com/in/…" />
          <Field name="githubUrl" label="GitHub" type="url" placeholder="https://github.com/…" />
          <Field name="websiteUrl" label={t("website")} type="url" placeholder="https://yoursite.com" />

          <div className="space-y-1.5">
            <Label htmlFor="add-candidate-resume">{t("resume")}</Label>
            <Input
              id="add-candidate-resume"
              type="file"
              accept=".pdf,.doc,.docx,.txt,.json"
              onChange={(event) => {
                setResume(event.target.files?.[0] ?? null);
                setResumeError(null);
              }}
            />
            <p className="text-[12.5px] text-muted-foreground">{t("resumeHint")}</p>
            {resumeError ? (
              <p className="text-[12.5px] text-destructive" role="alert">
                {resumeError}
              </p>
            ) : null}
          </div>

          {openJobs.length > 0 ? (
            <div className="space-y-1.5">
              <Label htmlFor="add-candidate-apply-job">{t("addToJob")}</Label>
              <Select value={applyJobId} onValueChange={setApplyJobId}>
                <SelectTrigger id="add-candidate-apply-job" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_JOB}>{t("noJob")}</SelectItem>
                  {openJobs.map((job) => (
                    <SelectItem key={job.id} value={job.id}>
                      {job.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[12.5px] text-muted-foreground">{t("addToJobHint")}</p>
            </div>
          ) : null}

          <div className="rounded-lg border bg-muted/20 p-4">
            <label className="flex items-center gap-2 text-sm font-medium">
              <Checkbox
                checked={referring}
                onCheckedChange={(checked) => setReferring(checked === true)}
              />
              {t("referCandidate")}
            </label>
            {referring ? (
              <div className="mt-3 space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="add-candidate-referrer">{t("referredBy")}</Label>
                  <Select value={referredById} onValueChange={setReferredById}>
                    <SelectTrigger id="add-candidate-referrer" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {members.map((member) => (
                        <SelectItem key={member.userId} value={member.userId}>
                          {member.userId === currentUserId ? t("you") : member.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="add-candidate-job">{t("jobOptional")}</Label>
                  <Select value={jobId} onValueChange={setJobId}>
                    <SelectTrigger id="add-candidate-job" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_JOB}>{t("noSpecificJob")}</SelectItem>
                      {jobs.map((job) => (
                        <SelectItem key={job.id} value={job.id}>
                          {job.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="add-candidate-referral-note">{t("noteOptional")}</Label>
                  <Textarea
                    id="add-candidate-referral-note"
                    name="referralNote"
                    rows={3}
                    placeholder={t("fitNotePlaceholder")}
                  />
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={featured}
                    onCheckedChange={(checked) => setFeatured(checked === true)}
                  />
                  {t("featuredReferral")}
                </label>
              </div>
            ) : null}
          </div>
        </form>
      </SidePanel>
  );
}

function Field({
  name,
  label,
  type,
  placeholder,
  required,
}: {
  name: string;
  label: string;
  type?: string;
  placeholder?: string;
  required?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={`add-candidate-${name}`}>{label}</Label>
      <Input
        id={`add-candidate-${name}`}
        name={name}
        type={type}
        placeholder={placeholder}
        required={required}
      />
    </div>
  );
}
