import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("./actions", () => ({}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("./SignatureStatusCard", () => ({ SignatureStatusCard: () => null, useSignerActions: () => ({}) }));
vi.mock("./DocumentDetailDialogs", () => ({
  LegalHoldDialog: () => null,
  RecordOfflineSignatureDialog: () => null,
  RenameDialog: () => null,
  SendForSignatureDialog: () => null,
  VoidSignatureDialog: () => null,
}));
vi.mock("./DocumentShared", async () => ({
  AccessDialog: () => null,
  UploadDialog: () => null,
  StatusPill: () => null,
  formatActivityType: () => "",
  formatDate: () => "",
}));
vi.mock("./DocumentFieldPlacementDialog", () => ({ DocumentFieldPlacementDialog: () => null }));
vi.mock("./DocumentVersionsPanel", () => ({ DocumentVersionsPanel: () => null }));
vi.mock("./LegalHoldLiftDialog", () => ({ LegalHoldLiftDialog: () => null }));
vi.mock("@/features/candidates/DocxViewer", () => ({ DocxViewer: () => null }));
vi.mock("@/features/candidates/PdfViewer", () => ({ PdfViewer: () => null }));

import { render } from "@/components/ui/render-for-test";

import { DocumentDetailView } from "./DocumentDetailView";
import type { DocumentDetailBundle } from "./shared";

const archived = {
  id: "d1",
  name: "Synthetic",
  status: "archived",
  signatureStatus: "unsigned",
  mimeType: "text/plain",
  sizeBytes: 1,
  version: 1,
  checksum: "c",
  currentAccessLevel: "manage",
  associations: [],
  associationLabels: [],
  candidateIds: [],
  jobIds: [],
  assignments: [],
  accessRoles: [],
  accessMembers: [],
  activity: [],
  legalHolds: [],
  categoryId: null,
  category: null,
  ownerId: null,
  ownerName: null,
  expiresAt: null,
  signedAt: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const bundle = {
  data: {
    documents: [],
    categories: [],
    members: [],
    currentUserId: "u1",
    canManage: true,
    canDelete: true,
    canShare: true,
    canSetUpSigning: false,
    remoteSignEnabled: false,
    associationOptions: [],
    esign: { connected: false, hasWebhookSecret: false },
  },
  document: archived,
  versions: [],
  signature: null,
} as unknown as DocumentDetailBundle;

describe("an archived document", () => {
  it("can be held again, which is how a release is undone", () => {
    const html = render(<DocumentDetailView bundle={bundle} />);
    const button = /<button[^>]*>(?:(?!<\/button>).)*Place legal hold<\/button>/.exec(html)?.[0];
    expect(button).toBeDefined();
    expect(button).not.toContain('disabled=""');
  });
});
