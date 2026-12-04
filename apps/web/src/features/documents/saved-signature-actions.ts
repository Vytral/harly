"use server";

import { createHash, randomUUID } from "node:crypto";

import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { db, savedSignatures, workspaceSettings } from "@harly/db";

import { requirePermission } from "@/features/workspaces/permissions-server";
import { storage } from "@/lib/storage";
import { deleteStorageObjects } from "./storage-cleanup";
import { pngDimensionsAllowed } from "./png-dimensions";
import {
  validateVectorSaveInput,
  verifyVectorPayload,
} from "./signature-vector";
import { serverVectorExtractor } from "./signature-vector-server";

const MAX_SIGNATURE_BYTES = 500 * 1024;
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const signatureSchema = z.object({ pngBase64: z.string().max(700_000) });

type ServerTranslator = Awaited<ReturnType<typeof getTranslations>>;

export type SavedSignatureEntry =
  | { id: string; createdAt: Date; kind: "png"; dataUrl: string }
  | { id: string; createdAt: Date; kind: "vector"; vectorData: string };

function key(workspaceId: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(workspaceId)) throw new Error("Invalid workspace.");
  return `workspaces/${workspaceId}/signatures/saved/${randomUUID()}.png`;
}

function vectorKey(workspaceId: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(workspaceId)) throw new Error("Invalid workspace.");
  return `workspaces/${workspaceId}/signatures/saved/${randomUUID()}.vector.txt`;
}

function decodePng(input: string, t: ServerTranslator) {
  const raw = input.startsWith("data:") ? input.slice(input.indexOf(",") + 1) : input;
  const bytes = Buffer.from(raw, "base64");
  if (bytes.length <= 0 || bytes.length > MAX_SIGNATURE_BYTES || !bytes.subarray(0, 8).equals(PNG_HEADER)) {
    throw new Error(t("signatureTooLarge"));
  }
  // Declared pixel size, read from IHDR: a tiny file can still expand to a huge
  // bitmap when it is later decoded for signing.
  if (!pngDimensionsAllowed(bytes)) throw new Error(t("invalidImage"));
  return bytes;
}

export async function saveSignature(input: unknown) {
  const t = await getTranslations("server.documents.savedSignatureActions");
  const context = await requirePermission("documents:manage");
  const parsed = signatureSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalidImage") };
  const [settings] = await db
    .select({ enabled: workspaceSettings.savedSignaturesEnabled })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, context.organization.id))
    .limit(1);
  if (!settings?.enabled) return { ok: false, error: t("notEnabled") };
  try {
    const bytes = decodePng(parsed.data.pngBase64, t);
    const storageKey = key(context.organization.id);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    await storage.put(storageKey, bytes, "image/png");
    const [saved] = await db.insert(savedSignatures).values({
      workspaceId: context.organization.id,
      ownerType: "user",
      ownerId: context.user.id,
      storageKey,
      mimeType: "image/png",
      sizeBytes: bytes.byteLength,
      checksum,
    }).returning({ id: savedSignatures.id });
    if (!saved) throw new Error(t("couldNotSave"));
    return { ok: true, id: saved.id };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : t("couldNotSave") };
  }
}

export async function listSavedSignatures(): Promise<SavedSignatureEntry[]> {
  const context = await requirePermission("documents:manage");
  const rows = await db
    .select({ id: savedSignatures.id, createdAt: savedSignatures.createdAt, kind: savedSignatures.kind, storageKey: savedSignatures.storageKey })
    .from(savedSignatures)
    .where(and(eq(savedSignatures.workspaceId, context.organization.id), eq(savedSignatures.ownerType, "user"), eq(savedSignatures.ownerId, context.user.id), isNull(savedSignatures.deletedAt)))
    .orderBy(desc(savedSignatures.createdAt));
  const withImages = await Promise.all(
    rows.map(async (row) => {
      try {
        const bytes = await storage.read(row.storageKey);
        if (row.kind === "vector") {
          return { id: row.id, createdAt: row.createdAt, kind: "vector" as const, vectorData: bytes.toString("utf8") };
        }
        return { id: row.id, createdAt: row.createdAt, kind: "png" as const, dataUrl: `data:image/png;base64,${bytes.toString("base64")}` };
      } catch {
        return null;
      }
    }),
  );
  return withImages.filter((row) => row !== null);
}

/**
 * Server-side vector verification (fail closed): the payload must actually
 * decompress into a sane outline. Shape pre-check lives in the pure
 * `validateVectorSaveInput` (client-safe, unit-tested without DB).
 */

async function assertDecompressableVector(vectorData: string): Promise<{ width: number; height: number; curves: number } | null> {
  // Legacy build on the server (default build needs DOM); fail closed.
  return verifyVectorPayload(vectorData, serverVectorExtractor);
}

export async function saveVectorSignature(input: unknown) {
  const t = await getTranslations("server.documents.savedSignatureActions");
  const context = await requirePermission("documents:manage");
  const parsed = validateVectorSaveInput(input, await getTranslations("server.documents.signatureVector"));
  if (!parsed.ok) return parsed;
  const [settings] = await db
    .select({ enabled: workspaceSettings.savedSignaturesEnabled })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, context.organization.id))
    .limit(1);
  if (!settings?.enabled) return { ok: false, error: t("notEnabled") };
  try {
    const meta = await assertDecompressableVector(parsed.vectorData);
    if (!meta) return { ok: false, error: t("vectorNotVerified") };
    const bytes = Buffer.from(parsed.vectorData, "utf8");
    const storageKey = vectorKey(context.organization.id);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    await storage.put(storageKey, bytes, "text/plain");
    const [saved] = await db.insert(savedSignatures).values({
      workspaceId: context.organization.id,
      ownerType: "user",
      ownerId: context.user.id,
      kind: "vector",
      storageKey,
      mimeType: "text/plain",
      sizeBytes: bytes.byteLength,
      checksum,
    }).returning({ id: savedSignatures.id });
    if (!saved) throw new Error(t("vectorCouldNotSave"));
    return { ok: true, id: saved.id };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : t("vectorCouldNotSave") };
  }
}

export async function deleteSavedSignature(input: { id: string }) {
  const t = await getTranslations("server.documents.savedSignatureActions");
  const context = await requirePermission("documents:manage");
  const parsed = z.object({ id: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalidSignature") };
  const [signature] = await db.select({ storageKey: savedSignatures.storageKey })
    .from(savedSignatures)
    .where(and(eq(savedSignatures.id, parsed.data.id), eq(savedSignatures.workspaceId, context.organization.id), eq(savedSignatures.ownerType, "user"), eq(savedSignatures.ownerId, context.user.id), isNull(savedSignatures.deletedAt)))
    .limit(1);
  if (!signature) return { ok: false, error: t("notFound") };
  await db.update(savedSignatures).set({ deletedAt: new Date() }).where(eq(savedSignatures.id, parsed.data.id));
  await deleteStorageObjects([signature.storageKey], { savedSignatureId: parsed.data.id });
  return { ok: true };
}
