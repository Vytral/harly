import "server-only";

import type { db } from "@harly/db";

import { createLogger } from "@/lib/logger";

import { applicationHooks } from "./registry";
import type {
  ApplicationCreatedContext,
  ApplicationTransitionedContext,
  HookTx,
} from "./types";

const log = createLogger("application-hooks");

type Contexts = {
  created: ApplicationCreatedContext;
  transitioned: ApplicationTransitionedContext;
};

export async function runHooksInTransaction<Name extends keyof Contexts>(
  name: Name,
  tx: HookTx,
  context: Contexts[Name],
): Promise<void> {
  for (const hook of applicationHooks) {
    const phases = hook[name] as
      | { inTransaction?(tx: HookTx, context: Contexts[Name]): Promise<void> }
      | undefined;
    await phases?.inTransaction?.(tx, context);
  }
}

export async function runHooksAfterCommit<Name extends keyof Contexts>(
  name: Name,
  context: Contexts[Name],
  database: typeof db,
): Promise<void> {
  for (const hook of applicationHooks) {
    const phases = hook[name] as
      | { afterCommit?(context: Contexts[Name], database: typeof db): Promise<void> }
      | undefined;
    try {
      await phases?.afterCommit?.(context, database);
    } catch (error) {
      log.error(
        { error, hook: hook.name, applicationId: context.application.id },
        `application ${name} hook failed after commit`,
      );
    }
  }
}
