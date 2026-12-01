import { documentStateTone, type StatusTone } from "@/lib/status-tone";

/** Column template for the hub list; the route's loading skeleton uses the same one. */
export const DOCUMENT_LIST_GRID =
  "md:grid-cols-[2.5rem_minmax(14rem,2.2fr)_8.5rem_minmax(7rem,1fr)_minmax(7rem,1fr)_7.5rem_6.5rem]";

export const DOCUMENT_MAX_SIZE = 25 * 1024 * 1024;

export const DOCUMENT_MIME_LABELS: Record<string, string> = {
  "application/pdf": "PDF",
  "application/msword": "DOC",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
  "image/png": "PNG",
  "image/jpeg": "JPG",
  "image/gif": "GIF",
  "image/webp": "WEBP",
};

/**
 * Translator for the `labels.documents` namespace. Helpers in this file accept
 * one instead of calling hooks, so they stay usable from client and server code.
 */
export type DocumentLabelTranslator = (
  key: string,
  values?: Record<string, string | number | Date>,
) => string;

export const DOCUMENT_STATUSES = ["active", "archived"] as const;

/** Labels live in `labels.documents.signatureStatus.<key>`; tones in `lib/status-tone.ts`. */
export const SIGNATURE_STATUSES = ["unsigned", "pending", "signed", "declined", "expired"] as const;

export function isSignatureStatus(value: string): value is SignatureStatus {
  return (SIGNATURE_STATUSES as readonly string[]).includes(value);
}

/**
 * One combined, scannable state for a document. Archived wins, then the
 * signature lifecycle; a lapsed business date only shows on a document that is
 * not already signed (a completed contract is not "expired" in the list).
 */
export function documentStateMeta(
  document: {
    status: string;
    signatureStatus: string;
    expiresAt: string | null;
  },
  t: DocumentLabelTranslator,
): { key: string; label: string; tone: StatusTone } {
  const key = documentStateKey(document);
  return { key, label: t(`state.${key}`), tone: documentStateTone(key) };
}

function documentStateKey(document: {
  status: string;
  signatureStatus: string;
  expiresAt: string | null;
}): string {
  if (document.status === "archived") return "archived";
  switch (document.signatureStatus) {
    case "pending":
    case "signed":
    case "declined":
    case "expired":
      return document.signatureStatus;
    default:
      return document.expiresAt && new Date(document.expiresAt).getTime() < Date.now() ? "lapsed" : "active";
  }
}

/** Relative hint for a business date: "in 12 days", "3 days ago", "today". */
export function describeExpiry(
  expiresAt: string | null,
  t: DocumentLabelTranslator,
  now: number = Date.now(),
): { label: string; tone: StatusTone; days: number } | null {
  if (!expiresAt) return null;
  const days = Math.round((new Date(expiresAt).getTime() - now) / 86_400_000);
  if (days < 0) return { label: t("expiry.passed", { count: -days }), tone: "danger", days };
  if (days === 0) return { label: t("expiry.today"), tone: "warning", days };
  return {
    label: t("expiry.upcoming", { count: days }),
    tone: days <= 30 ? "warning" : "neutral",
    days,
  };
}

export type SignerState = "waiting" | "invited" | "signed" | "declined" | "voided" | "expired";

/** Per-signer state from the recipient row; a sent link past its expiry reads as expired. */
export function deriveSignerState(
  recipient: { status: string; linkExpiresAt: string | null },
  now: number = Date.now(),
): SignerState {
  switch (recipient.status) {
    case "signed":
    case "completed":
      return "signed";
    case "declined":
      return "declined";
    case "voided":
      return "voided";
    case "sent":
    case "delivered":
    case "opened":
      return recipient.linkExpiresAt && new Date(recipient.linkExpiresAt).getTime() <= now
        ? "expired"
        : "invited";
    default:
      return "waiting";
  }
}

export type DocumentSignerItem = {
  id: string;
  name: string;
  email: string;
  order: number;
  state: SignerState;
  signedAt: string | null;
  declinedAt: string | null;
  declinedReason: string | null;
  linkExpiresAt: string | null;
  invitedAt: string | null;
  lastRemindedAt: string | null;
};

export type DocumentSignatureDetail = {
  envelopeId: string;
  provider: string;
  status: string;
  sentAt: string | null;
  completedAt: string | null;
  signers: DocumentSignerItem[];
  /** Artifact ids served by /api/documents/[id]/evidence/[artifactId]. */
  signedDocumentArtifactId: string | null;
  certificateArtifactId: string | null;
};

export type DocumentVersionItem = {
  id: string;
  versionNumber: number;
  sizeBytes: number;
  checksum: string;
  isCurrent: boolean;
  uploadedByName: string | null;
  createdAt: string;
};

/** What a document detail page needs: one document, its versions and signer progress. */
export type DocumentDetailBundle = {
  data: DocumentHubData;
  document: DocumentListItem;
  versions: DocumentVersionItem[];
  signature: DocumentSignatureDetail | null;
};

export type GenerateTemplateOption = { id: string; name: string; title: string };
export type GenerateTargetOption = {
  applicationId: string;
  candidateId: string;
  candidateName: string;
  jobTitle: string;
};

export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];
export type SignatureStatus = (typeof SIGNATURE_STATUSES)[number];
export type DocumentAssociationType =
  | "workspace"
  | "job"
  | "candidate"
  | "application"
  | "offer";

export type DocumentMember = {
  id: string;
  name: string;
  email: string;
  role: string;
};

export type DocumentCategoryItem = {
  id: string;
  name: string;
  slug: string;
  accent: string;
  active: boolean;
};

export type DocumentLinkedRecord = {
  type: "candidate" | "job" | "application" | "offer" | "other";
  id: string;
  name: string;
  href: string | null;
};

export type DocumentListItem = {
  id: string;
  name: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  checksum: string;
  status: DocumentStatus;
  signatureStatus: SignatureStatus;
  signatureProvider: string | null;
  signatureEnvelopeId: string | null;
  signatureUrl: string | null;
  manualSignedById: string | null;
  manualSignedByName: string | null;
  manualSignedAt: string | null;
  manualSignatureNote: string | null;
  expiresAt: string | null;
  ownerId: string | null;
  ownerName: string | null;
  ownerImage: string | null;
  createdByName: string | null;
  category: DocumentCategoryItem | null;
  /**
   * What the document is linked to, by name ("Ava Thompson", "Senior Frontend
   * Engineer"), only for records the caller can see; "Workspace" when it has
   * no link. Use `associations` for links.
   */
  associationLabels: string[];
  /** The visible linked records, with a name and the page that opens them. */
  associations: DocumentLinkedRecord[];
  /** Candidate ids this document is linked to, so a candidate-scoped hub view can filter precisely. */
  candidateIds: string[];
  /** Job ids this document is linked to, for the hub's "linked to" filter. */
  jobIds: string[];
  accessRoles: Array<{ roleKey: string; accessLevel: "read" | "manage" }>;
  accessMembers: Array<{ userId: string; accessLevel: "read" | "manage" }>;
  assignments: Array<{ userId: string; assignmentType: "owner" | "reviewer" }>;
  activity: Array<{ id: string; type: string; actorName: string | null; createdAt: string }>;
  versionCount: number;
  currentVersion: number;
  legalHolds: Array<{
    id: string;
    reason: string;
    reference: string | null;
    placedAt: string;
    releasedAt: string | null;
  }>;
  updatedAt: string;
  createdAt: string;
  /** This user's resolved ACL level for this document — "read" means send/sign/manage actions are restricted. */
  currentAccessLevel: "read" | "manage";
};

export type DocumentHubData = {
  documents: DocumentListItem[];
  categories: DocumentCategoryItem[];
  members: DocumentMember[];
  currentUserId: string;
  canManage: boolean;
  canDelete: boolean;
  canShare: boolean;
  /** May open signature settings (settings:edit) to turn on a sending channel. */
  canSetUpSigning: boolean;
  remoteSignEnabled: boolean;
  associationOptions: Array<{ type: "candidate" | "job"; id: string; label: string }>;
  esign: { connected: boolean; hasWebhookSecret: boolean };
};

export function formatDocumentSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes > 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

export function documentTypeLabel(mimeType: string, t: DocumentLabelTranslator) {
  return DOCUMENT_MIME_LABELS[mimeType] ?? t("fileType.fallback");
}

export function isPreviewable(mimeType: string) {
  return mimeType === "application/pdf" || mimeType.startsWith("image/") || mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
}

export function slugifyDocumentCategory(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "category";
}
