/**
 * A rejection whose email is held back must be indistinguishable, for the
 * candidate, from an application still in progress. See README.md.
 */
import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db, organization, user } from "@harly/db";

vi.mock("next/headers", async () => {
  const { host } = await import("./host");
  return {
    cookies: async () => ({
      get: () => ({ value: host.sessionToken }),
      set: () => undefined,
      delete: () => undefined,
    }),
    headers: async () => new Headers(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("next/server", async (importOriginal) => {
  const { host } = await import("./host");
  return {
    ...(await importOriginal<typeof import("next/server")>()),
    after: (work: () => Promise<unknown>) => {
      host.pending.push(Promise.resolve().then(work));
    },
  };
});
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/lib/email", async (importOriginal) => {
  const { host } = await import("./host");
  const send = async (workspaceId: string, options: Record<string, unknown>) => {
    host.mailbox.push({ workspaceId, options });
    return { messageId: `<${host.mailbox.length}@example.test>`, from: "Northwind <jobs@example.test>", text: "" };
  };
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    sendWorkspaceEmail: send,
    getWorkspaceEmailSender: async (workspaceId: string) => ({
      send: (options: Record<string, unknown>) => send(workspaceId, options),
    }),
  };
});
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));
// Uploads are not under test: the bytes are whatever the candidate said.
vi.mock("@/features/documents/verify", () => ({
  verifyUploadedDocument: vi.fn(async ({ checksum }: { checksum: string }) => ({ checksum })),
}));

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

import { describeDifferences, differences, normalise, toData } from "./compare";
import { surfaces } from "./surfaces";
import type { Surface } from "./surface";
import { applyPhase, PHASE_ORDER, variants, type Phase } from "./variants";
import { buildWorld, settle, type World } from "./worlds";

/** Surfaces that only read run before the ones that change the world. */
const ordered = [...surfaces.filter((s) => !s.acts), ...surfaces.filter((s) => s.acts)];

async function observe(surface: Surface, world: World, from: number) {
  world.enter();
  let data: unknown;
  try {
    data = await toData(await surface.observe(world));
  } catch (error) {
    // A redirect or a missing page is an answer too.
    const message = (error as Error).message;
    if (!/^(redirect |notFound)/.test(message)) throw error;
    data = { answer: message };
  }
  await settle();
  return normalise(data, { labels: world.labels, run: { from, to: Date.now() + 5_000 } });
}

// CI runs the variants in parts, "1/2" and "2/2"; without it they all run.
const [part, parts] = (process.env.SECRECY_SHARD ?? "1/1").split("/").map(Number) as [number, number];
const selected = variants.filter((_, index) => index % parts === part - 1);

describe.skipIf(!runPipelineIntegration)("a held rejection is indistinguishable (database)", () => {
  const userId = `secrecy-user-${randomUUID().slice(0, 8)}`;
  const workspaces: string[] = [];

  beforeAll(async () => {
    await db.insert(user).values({
      id: userId,
      name: "Robin Recruiter",
      email: `${userId}@example.test`,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });
  async function removeWorlds() {
    for (const id of workspaces.splice(0)) await db.delete(organization).where(eq(organization.id, id));
  }
  afterAll(async () => {
    await removeWorlds();
    await db.delete(user).where(eq(user.id, userId));
  });

  it.each(selected)("$name", { timeout: 120_000 }, async (variant) => {
    // Older than anything the run itself writes.
    const from = Date.now() - 10 * 60_000;
    const base = new Date(Math.floor(Date.now() / 60_000) * 60_000);
    const build = async () => {
      const tag = randomUUID().slice(0, 8);
      // Named before it exists, so a half-built world is removed too.
      workspaces.push(`secrecy-${tag}`);
      const world = await buildWorld({ base, userId, tag, options: variant.world });
      await variant.both?.(world);
      return world;
    };

    const failures: string[] = [];
    const used = new Set<object>();
    for (const phase of variant.phases) {
      // New twins for every phase: nothing one phase did can hide or fake a difference in the next.
      const active = await build();
      const rejected = await build();
      await variant.active?.(active);
      await variant.rejected(rejected);
      await applyPhase(rejected, phase);
      await variant.activeAt?.[phase]?.(active);
      for (const surface of ordered) {
        if (surface.heldOnly && phase !== "held") continue;
        const found = differences(await observe(surface, active, from), await observe(surface, rejected, from));
        const known = (variant.known ?? []).filter((k) => k.surface === surface.name && k.phases.includes(phase));
        const unexplained = found.filter((difference) => {
          const match = known.find((k) => k.path.test(difference.path));
          if (match) used.add(match);
          return !match;
        });
        if (expectsDifference(surface, variant, phase)) {
          if (found.length === 0) failures.push(`[${phase}] ${surface.name}: should differ once told, and does not`);
        } else if (unexplained.length > 0) {
          failures.push(`[${phase}] ${surface.name}:\n${describeDifferences(unexplained)}`);
        }
      }
      // Gone at once, so no cron of a parallel test keeps working on them.
      await removeWorlds();
    }
    for (const entry of variant.known ?? []) {
      if (!used.has(entry)) failures.push(`known difference no longer happens: ${entry.surface} (${entry.reason})`);
    }
    expect(failures.join("\n\n")).toBe("");
  });
});

function expectsDifference(surface: Surface, variant: (typeof variants)[number], phase: Phase) {
  const reveals = variant.later?.[surface.name] ?? surface.reveals;
  if (!variant.told || reveals === "never") return false;
  return PHASE_ORDER.indexOf(phase) >= PHASE_ORDER.indexOf(reveals);
}
