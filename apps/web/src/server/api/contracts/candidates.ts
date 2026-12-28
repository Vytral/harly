import { STAGE_KINDS } from "@harly/db/stage-kind";

import { APPLICATION_STATUSES, CANDIDATE_SORTS, FOLLOW_UP_VALUES } from "@/features/filters/candidate-filter";

import { queryFlag, repeated } from "./list-params";
import { z } from "zod";
import { httpUrlSchema } from "@harly/validators";
import {
  candidateCreateSchema,
  candidateNoteCreateSchema,
  candidateTagCreateSchema,
  candidateUpdateSchema,
} from "@/server/api/schemas";
import { resumeInputSchema } from "@/lib/mcp/tools/candidates/resume-input";
import { maxResumeFileSize } from "@/lib/storage-validation";

import { communicationSchema } from "@/features/comms/log-api";

import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const noteSchema = z.object({
  id: z.string().uuid(),
  body: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  author: z.object({
    id: z.string(),
    name: z.string(),
  }),
  mentions: z.array(
    z.object({
      userId: z.string(),
      name: z.string(),
    }),
  ),
});

const tagSchema = z.object({
  id: z.string().uuid(),
  label: z.string(),
  createdAt: z.string(),
});

const fileSchema = z.object({
  id: z.string().uuid(),
  fileName: z.string(),
  fileType: z.string().nullable(),
  fileSize: z.number().nullable(),
  createdAt: z.string(),
});

const candidateSchema = z.object({
  id: z.string().uuid(),
  firstName: z.string(),
  lastName: z.string(),
  email: z.string().email(),
  phone: z.string().nullable(),
  address: z.string().nullable(),
  location: z.string().nullable(),
  headline: z.string().nullable(),
  summary: z.string().nullable(),
  linkedinUrl: httpUrlSchema.nullable(),
  githubUrl: httpUrlSchema.nullable(),
  websiteUrl: httpUrlSchema.nullable(),
  educationEntries: z.array(z.any()),
  experienceEntries: z.array(z.any()),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** What the candidate said about when they can start and talk. */
  availability: z.object({
    earliestStartDate: z.string().nullable(),
    noticePeriod: z.string().nullable(),
    interview: z.string().nullable(),
  }),
  /** Until when they agreed to be kept in the talent pool; null without consent. */
  talentConsentExpiresAt: z.string().nullable(),
});

const candidateIdPath = z.object({ id: z.string().uuid() });
const candidateTagPath = z.object({
  id: z.string().uuid(),
  tagId: z.string().uuid(),
});
const candidateFilePath = z.object({
  id: z.string().uuid(),
  fileId: z.string().uuid(),
});
const candidateQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().optional(),
  // Empty values are refused: a find-or-create with a blank variable must not
  // fall back to the whole directory.
  email: z.string().trim().min(1).max(254).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  updatedSince: z.iso.datetime({ offset: true }).optional(),
  tag: z.string().trim().min(1).max(120).optional(),
  // The filters of the candidate directory. Values of one are OR'ed, filters AND'ed.
  job: repeated(z.uuid()),
  dept: repeated(z.string().trim().min(1).max(200)),
  role: repeated(z.string().trim().min(1).max(200)),
  stageKind: repeated(z.enum(STAGE_KINDS)),
  stage: repeated(z.string().trim().min(1).max(200)),
  status: repeated(z.enum(APPLICATION_STATUSES)),
  owner: repeated(z.string().trim().min(1).max(200)),
  source: repeated(z.string().trim().min(1).max(200)),
  tagMode: z.enum(["any", "all"]).optional(),
  skill: repeated(z.string().trim().min(1).max(200)),
  reason: repeated(z.string().trim().min(1).max(200)),
  appliedFrom: z.iso.date().optional(),
  appliedTo: z.iso.date().optional(),
  stageDaysOver: z.coerce.number().int().min(0).max(9999).optional(),
  contactedBefore: z.iso.date().optional(),
  followUp: z.enum(FOLLOW_UP_VALUES).optional(),
  inPool: queryFlag,
  referred: queryFlag,
  mine: queryFlag,
  stalled: queryFlag,
  sort: z.enum(CANDIDATE_SORTS).optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

export const listCandidatesContract = defineContract({
  method: "GET",
  path: "/api/v1/candidates",
  operationId: "listCandidates",
  summary: "List candidates",
  description:
    "`email` matches the whole address and `q` any part of the name, email or headline, both ignoring case. `tag` matches a tag label and also needs the `tags:read` scope. With `updatedSince` the list is ordered by last change, oldest first, instead of newest first; a `cursor` only works with the ordering that produced it. The other parameters filter as the candidate list in Harly does, for the member who created the key: filters on applications (and `sort=oldest`, `search`) also need `applications:read`, `followUp` and `stalled` need `tasks:read`, `inPool` needs `pool:read`, and `search` (names, contact details, job, tags, notes, skills and employers) needs `notes:read` and `tags:read`. With `tagMode`, `tag` may repeat and matches labels exactly. `sort` changes the order and cannot be combined with `updatedSince`.",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:read"] },
  access: { records: "scoped" },
  parameters: { query: candidateQuery },
  responses: {
    200: successEnvelopeSchema(z.array(candidateSchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const createCandidateContract = defineContract({
  method: "POST",
  path: "/api/v1/candidates",
  operationId: "createCandidate",
  summary: "Create candidate",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:write"] },
  operation: "candidate.create",
  access: { records: "scoped" },
  idempotent: true,
  requestBody: candidateCreateSchema,
  responses: {
    201: successEnvelopeSchema(candidateSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const getCandidateContract = defineContract({
  method: "GET",
  path: "/api/v1/candidates/{id}",
  operationId: "getCandidate",
  summary: "Get candidate",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:read"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "candidate" },
    ],
  },
  parameters: { path: candidateIdPath },
  responses: {
    200: successEnvelopeSchema(candidateSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const updateCandidateContract = defineContract({
  method: "PATCH",
  path: "/api/v1/candidates/{id}",
  operationId: "updateCandidate",
  summary: "Update candidate",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:write"] },
  operation: "candidate.update",
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "candidate" },
    ],
  },
  parameters: { path: candidateIdPath },
  requestBody: candidateUpdateSchema,
  responses: {
    200: successEnvelopeSchema(candidateSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const deleteCandidateContract = defineContract({
  method: "DELETE",
  path: "/api/v1/candidates/{id}",
  operationId: "deleteCandidate",
  summary: "Delete candidate",
  description:
    "Moves the candidate to the trash, like the dashboard. It needs the `candidates:delete` scope (`candidates:write` is not enough), refuses a candidate with a hired application with `409`, and can be undone from Settings. Permanent erasure is a dashboard operation.",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:delete"] },
  operation: "candidate.delete",
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "candidate" },
    ],
  },
  parameters: { path: candidateIdPath },
  responses: {
    200: successEnvelopeSchema(z.object({ deleted: z.boolean() })),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
  },
});

export const listCandidateCommunicationsContract = defineContract({
  method: "GET",
  path: "/api/v1/candidates/{id}/communications",
  operationId: "listCandidateCommunications",
  summary: "List what was sent to a candidate",
  description:
    "Emails, messages and portal notices to the candidate, waiting ones included, and the decisions not to send with their reason. Newest first. Read only. It never returns message bodies or addresses of the candidate, and delivery beyond what the provider reported is unknown.",
  tags: ["Candidates"],
  auth: { scopes: ["candidates:read"] },
  access: {
    records: "scoped",
    refs: [{ from: "path", field: "id", resource: "candidate" }],
  },
  parameters: {
    path: candidateIdPath,
    query: z.object({
      applicationId: z.string().uuid().optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      cursor: z.string().optional(),
    }),
  },
  responses: {
    200: successEnvelopeSchema(z.array(communicationSchema)),
    400: errorEnvelopeSchema,
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const listCandidateNotesContract = defineContract({
  method: "GET",
  path: "/api/v1/candidates/{id}/notes",
  operationId: "listCandidateNotes",
  summary: "List candidate notes",
  tags: ["Candidates"],
  auth: { scopes: ["notes:read"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "candidate" },
    ],
  },
  parameters: { path: candidateIdPath },
  responses: {
    200: successEnvelopeSchema(z.array(noteSchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const createCandidateNoteContract = defineContract({
  method: "POST",
  path: "/api/v1/candidates/{id}/notes",
  operationId: "createCandidateNote",
  summary: "Create candidate note",
  tags: ["Candidates"],
  auth: { scopes: ["notes:write"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "candidate" },
    ],
  },
  idempotent: true,
  parameters: { path: candidateIdPath },
  requestBody: candidateNoteCreateSchema,
  responses: {
    201: successEnvelopeSchema(noteSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const listCandidateTagsContract = defineContract({
  method: "GET",
  path: "/api/v1/candidates/{id}/tags",
  operationId: "listCandidateTags",
  summary: "List candidate tags",
  tags: ["Candidates"],
  auth: { scopes: ["tags:read"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "candidate" },
    ],
  },
  parameters: { path: candidateIdPath },
  responses: {
    200: successEnvelopeSchema(z.array(tagSchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const createCandidateTagContract = defineContract({
  method: "POST",
  path: "/api/v1/candidates/{id}/tags",
  operationId: "createCandidateTag",
  summary: "Create candidate tag",
  tags: ["Candidates"],
  auth: { scopes: ["tags:write"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "candidate" },
    ],
  },
  idempotent: true,
  parameters: { path: candidateIdPath },
  requestBody: candidateTagCreateSchema,
  responses: {
    200: successEnvelopeSchema(tagSchema),
    201: successEnvelopeSchema(tagSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const deleteCandidateTagContract = defineContract({
  method: "DELETE",
  path: "/api/v1/candidates/{id}/tags/{tagId}",
  operationId: "deleteCandidateTag",
  summary: "Delete candidate tag",
  tags: ["Candidates"],
  auth: { scopes: ["tags:write"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "candidate" },
    ],
  },
  parameters: { path: candidateTagPath },
  responses: {
    200: successEnvelopeSchema(z.object({ deleted: z.boolean() })),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const listCandidateFilesContract = defineContract({
  method: "GET",
  path: "/api/v1/candidates/{id}/files",
  operationId: "listCandidateFiles",
  summary: "List candidate files",
  tags: ["Candidates"],
  auth: { scopes: ["files:read"] },
  access: {
    records: "scoped",
    refs: [
      { from: "path", field: "id", resource: "candidate" },
    ],
  },
  parameters: { path: candidateIdPath },
  responses: {
    200: successEnvelopeSchema(z.array(fileSchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const getCandidateFileContentContract = defineContract({
  method: "GET",
  path: "/api/v1/candidates/{id}/files/{fileId}/content",
  operationId: "getCandidateFileContent",
  summary: "Download a candidate file",
  description:
    "Answers `302` with a `Location` that serves the file for 60 seconds. The link stops working early if the key is revoked or its creator can no longer see the candidate. Follow it at once and do not store it.",
  tags: ["Candidates"],
  auth: { scopes: ["files:read"], keyTypes: ["secret"] },
  access: {
    records: "scoped",
    refs: [{ from: "path", field: "id", resource: "candidate" }],
  },
  parameters: { path: candidateFilePath },
  responses: {
    302: { description: "Redirect to a short-lived download link." },
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
  },
});

export const uploadCandidateFileContract = defineContract({
  method: "POST",
  path: "/api/v1/candidates/{id}/files",
  operationId: "uploadCandidateFile",
  summary: "Upload a candidate file",
  description:
    "Attaches a resume (PDF, DOC, DOCX, TXT or JSON Resume, at most 10 MB) given as base64 or as a public https link. The content must match the file name. It is parsed like an upload from the dashboard. Sending a file the candidate already has returns that file with `200`.",
  tags: ["Candidates"],
  auth: { scopes: ["files:write"], keyTypes: ["secret"] },
  access: {
    records: "scoped",
    refs: [{ from: "path", field: "id", resource: "candidate" }],
  },
  idempotent: true,
  parameters: { path: candidateIdPath },
  requestBody: {
    schema: resumeInputSchema,
    maxBytes: Math.ceil((maxResumeFileSize * 4) / 3) + 64 * 1024,
  },
  responses: {
    200: successEnvelopeSchema(fileSchema),
    201: successEnvelopeSchema(fileSchema),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
    404: errorEnvelopeSchema,
    409: errorEnvelopeSchema,
    422: errorEnvelopeSchema,
  },
});

export const candidatesContracts = [
  listCandidatesContract,
  createCandidateContract,
  getCandidateContract,
  updateCandidateContract,
  deleteCandidateContract,
  listCandidateCommunicationsContract,
  listCandidateNotesContract,
  createCandidateNoteContract,
  listCandidateTagsContract,
  createCandidateTagContract,
  deleteCandidateTagContract,
  listCandidateFilesContract,
  getCandidateFileContentContract,
  uploadCandidateFileContract,
] as const;
