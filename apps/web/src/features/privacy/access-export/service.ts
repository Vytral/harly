import "server-only";

import { z } from "zod";

import type { AccessFlag } from "@/features/candidates/lifecycle/contract";
import { roleLabel } from "@/features/workspaces/permissions";
import { getLocale, getTranslations } from "@/i18n/server";
import { logAuditEvent } from "@/lib/audit-log";
import { storage } from "@/lib/storage";
import { enforcePersistentRateLimit, rateLimitResultFromError } from "@/server/api/ratelimit";

import { authorizeAccessExport, type AccessExportAccess, type AccessExportRefusal } from "./access";
import { archiveChunks, toStream, type DocumentTranslator } from "./build";
import { PART_LIMITS, planFiles, type PartLimits } from "./files";
import { accessSectionsOf, membersOf, prepareAccessExport, type PreparedExport } from "./prepare";
import { createScrubber } from "./scrub";
import { OMISSION_REASONS, type OmissionReason } from "./sections";

const NAMESPACE = "features.privacy.accessExport";
const PAGE_SIZE = 20;
const HOUR = 60 * 60 * 1000;
export const DOWNLOADS_PER_HOUR = 30;
const REVIEWS_PER_HOUR = 120;

async function withinLimit(kind: "review" | "download", access: AccessExportAccess, limit: number) {
  try {
    await enforcePersistentRateLimit(`dsar-export:${kind}:${access.context.organization.id}:${access.context.user.id}`, {
      limit,
      windowMs: HOUR,
    });
    return true;
  } catch (error) {
    if (rateLimitResultFromError(error) === null) throw error;
    return false;
  }
}

/** Ids, counts and reason codes only: never anything that is in the export. */
function audit(
  access: AccessExportAccess,
  action: "started" | "reviewed" | "omitted" | "downloaded",
  metadata: Record<string, unknown>,
  request: { ipAddress?: string; userAgent?: string } = {},
) {
  return logAuditEvent({
    workspaceId: access.context.organization.id,
    actorId: access.context.user.id,
    actorEmail: access.context.user.email,
    action: `dsar.access_export.${action}`,
    resourceType: "candidate",
    resourceId: access.candidate.id,
    severity: "warning",
    metadata,
    ...request,
  });
}

async function scrubberFor(
  access: AccessExportAccess,
  members: PreparedExport["members"],
  includeNames: boolean,
  t: DocumentTranslator,
) {
  return createScrubber({
    members,
    includeNames,
    labelOf: (person, number) => t("document.memberLabel", { role: roleLabel(person.role), number }),
    formerLabel: t("document.formerMember"),
    candidate: {
      name: `${access.candidate.firstName} ${access.candidate.lastName}`,
      email: access.candidate.email,
    },
  });
}

export type ReviewSection = { key: string; count: number; files: number; flags: Partial<Record<AccessFlag, number>> };

export type AccessExportOverview =
  | ({ ok: false } & (AccessExportRefusal | { reason: "rate_limited" }))
  | {
      ok: true;
      candidateName: string;
      sections: ReviewSection[];
      warnings: PreparedExport["warnings"];
      digest: string;
      /** Entries whose files take more than one download, before anything is left out. */
      parts: number;
    };

/** Opens a review: what the export would hold, by section. */
export async function getAccessExportOverview(candidateId: string): Promise<AccessExportOverview> {
  const access = await authorizeAccessExport(candidateId);
  if (!access.ok) return access;
  if (!(await withinLimit("review", access, REVIEWS_PER_HOUR))) return { ok: false, reason: "rate_limited" };
  const prepared = await prepareAccessExport(access);
  const files = planFiles(prepared.sections.flatMap((section) => section.attached.map((file) => ({ ...file, section: section.key }))));
  await audit(access, "started", {
    entries: prepared.sections.reduce((total, section) => total + section.refs.length, 0),
    files: files.length,
  });
  return {
    ok: true,
    candidateName: `${access.candidate.firstName} ${access.candidate.lastName}`,
    warnings: prepared.warnings,
    digest: prepared.digest,
    parts: Math.max(1, ...files.map((file) => file.part)),
    sections: prepared.sections
      .filter((section) => section.refs.length > 0)
      .map((section) => {
        const flags: ReviewSection["flags"] = {};
        for (const row of section.refs) for (const flag of row.flags) flags[flag] = (flags[flag] ?? 0) + 1;
        return { key: section.key, count: section.refs.length, files: section.attached.length, flags };
      }),
  };
}

export type ReviewEntry = { id: string; fields: Record<string, unknown>; flags: AccessFlag[]; files: string[] };

/** One page of a section for the reviewer, who sees team members by name. */
export async function getAccessExportEntries(candidateId: string, sectionKey: string, page: number) {
  const access = await authorizeAccessExport(candidateId);
  if (!access.ok) return { ok: false as const };
  const { sections } = await accessSectionsOf(access);
  const section = sections.find((item) => item.key === sectionKey);
  if (!section) return { ok: false as const };
  const refs = await section.list();
  const shown = refs.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const [loaded, attached, t] = await Promise.all([
    section.load(shown.map((row) => row.id)),
    section.files?.() ?? [],
    getTranslations(NAMESPACE),
  ]);
  const scrub = await scrubberFor(access, await membersOf(access.context.organization.id), true, t as DocumentTranslator);
  const flags = new Map(shown.map((row) => [row.id, row.flags]));
  return {
    ok: true as const,
    total: refs.length,
    pageSize: PAGE_SIZE,
    entries: loaded.map((entry): ReviewEntry => ({
      id: entry.id,
      fields: scrub(entry.fields),
      flags: flags.get(entry.id) ?? [],
      files: attached.filter((file) => file.entryId === entry.id).map((file) => file.name),
    })),
  };
}

const reason = z.enum(OMISSION_REASONS);
export const downloadSchema = z.object({
  digest: z.string().length(64),
  reviewed: z.literal(true),
  heldRejectionAcknowledged: z.boolean().default(false),
  includeNames: z.boolean().default(false),
  part: z.number().int().min(1).default(1),
  omittedSections: z.record(z.string().max(60), reason).default({}),
  omittedEntries: z
    .array(z.object({ section: z.string().max(60), id: z.string().max(200), reason }))
    .max(5000)
    .default([]),
});
export type DownloadInput = z.input<typeof downloadSchema>;

export type AccessExportDownload =
  | { ok: true; stream: ReadableStream<Uint8Array>; filename: string; part: number; parts: number }
  | ({ ok: false } & (AccessExportRefusal | { reason: "rate_limited" | "changed" | "held" | "invalid" }));

export async function buildAccessExport(
  candidateId: string,
  body: unknown,
  request: { ipAddress?: string; userAgent?: string } = {},
  limits: PartLimits = PART_LIMITS,
): Promise<AccessExportDownload> {
  const access = await authorizeAccessExport(candidateId);
  if (!access.ok) return access;
  const parsed = downloadSchema.safeParse(body);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  const input = parsed.data;
  if (!(await withinLimit("download", access, DOWNLOADS_PER_HOUR))) return { ok: false, reason: "rate_limited" };

  const prepared = await prepareAccessExport(access);
  if (prepared.digest !== input.digest) return { ok: false, reason: "changed" };
  if (prepared.warnings.heldRejection && !input.heldRejectionAcknowledged) return { ok: false, reason: "held" };

  const omittedIds = new Map<string, Set<string>>();
  const byReason = new Map<OmissionReason, number>();
  const bySection: Record<string, number> = {};
  const omitted: [string, OmissionReason][] = [];
  const leave = (section: string, id: string, why: OmissionReason) => {
    const ids = omittedIds.get(section) ?? new Set<string>();
    if (ids.has(id)) return;
    omittedIds.set(section, ids.add(id));
    byReason.set(why, (byReason.get(why) ?? 0) + 1);
    bySection[`${section}:${why}`] = (bySection[`${section}:${why}`] ?? 0) + 1;
    omitted.push([`${section}/${id}`, why]);
  };
  const known = new Map(prepared.sections.map((section) => [section.key, new Set(section.refs.map((row) => row.id))]));
  for (const [key, why] of Object.entries(input.omittedSections)) {
    if (!known.has(key)) return { ok: false, reason: "invalid" };
    for (const id of known.get(key)!) leave(key, id, why);
  }
  for (const entry of input.omittedEntries) {
    if (!known.get(entry.section)?.has(entry.id)) return { ok: false, reason: "invalid" };
    leave(entry.section, entry.id, entry.reason);
  }

  const attached = prepared.sections.flatMap((section) =>
    section.attached.map((file) => ({ ...file, section: section.key })),
  );
  // A file can hang from two records: leaving either one out keeps it out.
  const withheld = new Set(
    attached.filter((file) => omittedIds.get(file.section)?.has(file.entryId)).map((file) => file.storageKey),
  );
  const listed = new Set<string>();
  const files = planFiles(
    attached.filter((file) => {
      if (omittedIds.get(file.section)?.has(file.entryId)) return false;
      if (!file.storageKey) return true;
      if (withheld.has(file.storageKey) || listed.has(file.storageKey)) return false;
      listed.add(file.storageKey);
      return true;
    }),
    limits,
  );
  const parts = Math.max(1, ...files.map((file) => file.part));
  if (input.part > parts) return { ok: false, reason: "invalid" };

  // For every part: each request carries its own choices.
  await audit(access, "reviewed", {
    omitted: bySection,
    omittedTotal: omitted.length,
    includeNames: input.includeNames,
    heldRejectionAcknowledged: input.heldRejectionAcknowledged,
    part: input.part,
    parts,
  }, request);
  // Which entries, by id, in chunks the audit log keeps whole.
  for (let start = 0; start < omitted.length; start += 40) {
    await audit(access, "omitted", { entries: Object.fromEntries(omitted.slice(start, start + 40)) }, request);
  }

  const locale = await getLocale();
  const t = (await getTranslations(NAMESPACE)) as unknown as DocumentTranslator;
  const scrub = await scrubberFor(access, prepared.members, input.includeNames, t);
  const preparedAt = new Date();
  const author = prepared.members.find((person) => person.userId === access.context.user.id);
  const chunks = archiveChunks({
    sections: prepared.sections,
    omittedIds,
    omittedByReason: byReason,
    files,
    part: input.part,
    parts,
    scrub,
    read: (key) => storage.read(key),
    t,
    lang: locale,
    header: {
      candidateName: `${access.candidate.firstName} ${access.candidate.lastName}`,
      workspaceName: access.context.organization.name,
      preparedBy: input.includeNames
        ? access.context.user.name
        : roleLabel(author?.role ?? access.context.roleKey),
      preparedAt,
      harlyVersion: process.env.NEXT_PUBLIC_HARLY_VERSION || "unknown",
      applications: access.applications.length,
    },
  });
  return {
    ok: true,
    part: input.part,
    parts,
    // No name or address in the file name.
    filename: `harly-access-export-${preparedAt.toISOString().slice(0, 10)}-${access.candidate.id.slice(0, 8)}${parts > 1 ? `-part${input.part}` : ""}.zip`,
    stream: toStream(chunks, async () => {
      await audit(access, "downloaded", { part: input.part, parts }, request);
    }),
  };
}
