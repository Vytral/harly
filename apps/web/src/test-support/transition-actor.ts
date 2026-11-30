import type { TransitionActor } from "@/features/applications/transitions";

/** An actor that may do everything: for tests that do not exercise permissions. */
export function allowAllActor(userId: string | null = null): TransitionActor {
  return { userId, authorize: async () => undefined };
}
