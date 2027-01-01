import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { createDatabaseClient, db, workspaceAutomationPolicies } from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

import { withWorkspaceAutomationEffectPermit } from "./operational-policy";

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

/** Resolves to "hung" instead of letting a deadlock take the suite with it. */
function within<T>(ms: number, work: Promise<T>): Promise<T | "hung"> {
  let timer: NodeJS.Timeout;
  const late = new Promise<"hung">((resolve) => (timer = setTimeout(() => resolve("hung"), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

describe.skipIf(!runPipelineIntegration)("the workspace effect permit", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db.insert(workspaceAutomationPolicies).values({ workspaceId: fx.workspaceId });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  beforeEach(() => setEnabled(true));

  const setEnabled = async (enabled: boolean) => {
    await db
      .update(workspaceAutomationPolicies)
      .set({ enabled })
      .where(eq(workspaceAutomationPolicies.workspaceId, fx.workspaceId));
  };

  const permit = <T>(effect: () => Promise<T>, database?: typeof db) =>
    withWorkspaceAutomationEffectPermit({ workspaceId: fx.workspaceId, database, effect });

  it("does not let a pause return between the enabled check and the effect", async () => {
    const checked = gate();
    const proceed = gate();
    const order: string[] = [];
    let released = false;
    let lockedAtStart: boolean | undefined;
    // The real transaction, stopped right after it has read the policy.
    const stopAfterCheck = {
      transaction: async (run: (tx: unknown) => Promise<unknown>) => {
        await db.transaction((tx) =>
          run({
            insert: tx.insert.bind(tx),
            select: (fields: { enabled: typeof workspaceAutomationPolicies.enabled }) => ({
              from: () => ({
                where: (condition: Parameters<ReturnType<ReturnType<typeof tx.select>["from"]>["where"]>[0]) => ({
                  for: async (strength: "share") => {
                    const rows = await tx
                      .select(fields)
                      .from(workspaceAutomationPolicies)
                      .where(condition)
                      .for(strength);
                    checked.open();
                    await proceed.opened;
                    return rows;
                  },
                }),
              }),
            }),
          }),
        );
        released = true;
      },
    } as unknown as typeof db;

    const running = permit(async () => {
      lockedAtStart = !released;
      order.push("effect started");
    }, stopAfterCheck);
    await checked.opened;
    const pause = setEnabled(false).then(() => order.push("pause returned"));
    expect(await within(500, pause)).toBe("hung");
    proceed.open();
    await Promise.all([running, pause]);

    expect(order).toEqual(["effect started", "pause returned"]);
    expect(lockedAtStart).toBe(true);
  });

  it("starts no effect after a pause has returned, with permits racing it", async () => {
    let refused = 0;
    let started = 0;
    for (let round = 0; round < 20; round += 1) {
      await setEnabled(true);
      let paused = false;
      let late = 0;
      const attempt = () =>
        permit(async () => {
          // Read at invocation: this is the moment the effect starts.
          if (paused) late += 1;
        }).then((result) => (result.started ? started++ : refused++));
      const before = Array.from({ length: 30 }, attempt);
      const pause = new Promise((resolve) => setTimeout(resolve, round % 7)).then(async () => {
        await setEnabled(false);
        paused = true;
      });
      const during = Array.from({ length: 30 }, attempt);
      await pause;
      const after = await Promise.all(Array.from({ length: 5 }, attempt));
      await Promise.all([...before, ...during]);
      expect(late).toBe(0);
      expect(after).toHaveLength(5);
    }
    expect(started).toBeGreaterThan(0);
    expect(refused).toBeGreaterThanOrEqual(100);
  }, 60_000);

  it("lets a pause return while an effect that already started is still running", async () => {
    const entered = gate();
    const finish = gate();
    const running = permit(async () => {
      entered.open();
      await finish.opened;
      return "done";
    });
    await entered.opened;

    const pause = await within(5_000, setEnabled(false));
    const refused = await permit(async () => "never");
    finish.open();

    expect(pause).not.toBe("hung");
    expect(refused).toEqual({ started: false });
    expect(await running).toEqual({ started: true, value: "done" });
  });

  it("works with a pool of one, including an effect that takes a permit of its own", async () => {
    const before = process.env.HARLY_DB_POOL_MAX;
    process.env.HARLY_DB_POOL_MAX = "1";
    const single = createDatabaseClient();
    process.env.HARLY_DB_POOL_MAX = before;
    try {
      const nested = permit(async () => {
        const inner = await permit(async () => {
          await single.db.select().from(workspaceAutomationPolicies).limit(1);
          return "inner";
        }, single.db);
        return inner;
      }, single.db);
      expect(await within(5_000, nested)).toEqual({
        started: true,
        value: { started: true, value: "inner" },
      });
    } finally {
      await single.sql.end({ timeout: 0 });
    }
  });

  it("keeps the outcome of a started effect when releasing the lock fails", async () => {
    const losesCommit = {
      transaction: async (run: Parameters<typeof db.transaction>[0]) => {
        await db.transaction(run);
        throw new Error("connection lost at commit");
      },
    } as unknown as typeof db;

    await expect(permit(async () => "sent", losesCommit)).resolves.toEqual({
      started: true,
      value: "sent",
    });
  });

  it("propagates what the effect throws", async () => {
    await expect(
      permit(async () => {
        throw new Error("provider said no");
      }),
    ).rejects.toThrow("provider said no");
  });
});
