import { z } from "zod";

import { operationPermission } from "@/features/workspaces/operation-permissions";
import { interpolateTemplate } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { emptyToUndef, id } from "../support/schemas";

const nullableDate = z.preprocess(emptyToUndef, z.iso.datetime().nullable().optional());

const createOfferWorkflowSchema = z.object({
  applicationId: z.string().min(1).optional(),
  title: z.string().trim().min(1).max(200),
  salaryAmount: z.preprocess(emptyToUndef, z.coerce.number().int().positive().max(100_000_000).nullable().optional()),
  currency: z.preprocess(emptyToUndef, z.string().trim().max(8).nullable().optional()),
  salaryPeriod: z.preprocess(emptyToUndef, z.enum(["annual", "monthly"]).nullable().optional()),
  equity: z.preprocess(emptyToUndef, z.string().trim().max(120).nullable().optional()),
  startDate: nullableDate,
  expiresAt: nullableDate,
  notes: z.preprocess(emptyToUndef, z.string().trim().max(5000).nullable().optional()),
});

export default defineAction<z.infer<typeof createOfferWorkflowSchema>>({
  id: "create_offer",
  version: 1,
  label: "Create offer",
  schema: createOfferWorkflowSchema,
  output: z.object({ offerId: id, applicationId: id, status: z.string().min(1) }).passthrough(),
  permission: operationPermission("offer.create"),
  category: "offers",
  effect: "internal_write",
  candidateVisible: false,
  targetFields: ["applicationId"],
  outputFields: ["offerId", "applicationId", "status"],
  integrationRequirements: [],
  simulation: {
    mode: "fixture",
    scenarios: ["success"],
    fixture: { offerId: "sim-offer-00000000-0000-4000-8000-000000000001", applicationId: "sim-application-1", status: "draft" },
  },
  manifest: {
    label: "Create offer",
    description: "Draft a formal job offer for the candidate's application.",
    targetPolicy: "trigger",
    inputs: [
      {
        name: "applicationId",
        type: "string",
        required: false,
        description: "Application ID. Inferred from trigger if omitted.",
        format: "uuid",
        supportsBinding: true,
      },
      {
        name: "salary",
        type: "number",
        required: true,
        description: "Annual or base compensation amount.",
        supportsBinding: true,
      },
      {
        name: "currency",
        type: "string",
        required: true,
        description: "ISO 4217 three-letter currency code (e.g. USD, EUR, CLP).",
        maxLength: 3,
        supportsBinding: false,
      },
      {
        name: "startDate",
        type: "string",
        required: false,
        description: "Proposed start date (YYYY-MM-DD).",
        format: "iso_date",
        supportsBinding: true,
      },
      {
        name: "notes",
        type: "string",
        required: false,
        description: "Internal notes or conditions.",
        maxLength: 2000,
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "offerId", type: "string", nullable: false, description: "Created offer ID" },
      { path: "status", type: "string", nullable: false, description: "Draft offer status" },
    ],
    examples: [
      {
        description: "Draft software engineer offer",
        input: {
          salary: { kind: "literal", value: 95000 },
          currency: { kind: "literal", value: "USD" },
          startDate: { kind: "literal", value: "2026-11-01" },
        },
      },
    ],
  },
  ui: {
    group: "Task",
    icon: "key",
    config: [
      { key: "title", kind: "text", required: true, maxLength: 200, placeholder: true },
      { key: "salaryAmount", kind: "text", placeholder: "120000" },
      { key: "currency", kind: "text", placeholder: "USD" },
      { key: "salaryPeriod", kind: "select", options: [{ value: "annual" }, { value: "monthly" }] },
      { key: "equity", kind: "text", placeholder: true },
      { key: "startDate", kind: "datetime" },
      { key: "expiresAt", kind: "datetime" },
      { key: "notes", kind: "textarea", maxLength: 5000 },
    ],
    bindings: [{ path: "offerId", labelKey: "bindings.outputs.offerId", example: "offer_123" }],
  },
  publish: { requires: ["application", "candidate"] },
  summarize: (input) => `Create offer: ${input.title}`,
  async run(input, ctx) {
    const { effectiveTarget, loadTemplateValues } = await import("../support/runtime");
    const { createOfferForApi } = await import("@/features/offers/service");
    const target = effectiveTarget(ctx);
    const applicationId = target.applicationId;
    if (!applicationId) return { success: false, error: "No application in trigger payload." };
    const { values } = await loadTemplateValues(ctx, target);
    try {
      const offer = await createOfferForApi({
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorUserId,
        applicationId,
        workflowEffectId: ctx.effectKey,
        values: {
          title: interpolateTemplate(input.title, values),
          salaryAmount: input.salaryAmount ?? null,
          currency: input.currency === undefined || input.currency === null ? null : interpolateTemplate(input.currency, values),
          salaryPeriod: input.salaryPeriod ?? null,
          equity: input.equity === undefined || input.equity === null ? null : interpolateTemplate(input.equity, values),
          startDate: input.startDate ? new Date(input.startDate) : null,
          expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
          notes: input.notes === undefined || input.notes === null ? null : interpolateTemplate(input.notes, values),
        },
        database: ctx.database,
      });
      return { success: true, data: { offerId: offer.id, applicationId: offer.applicationId, status: offer.status } };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : "Offer could not be created.", retryable: false, errorCode: "OFFER_CREATE_FAILED" };
    }
  },
});
