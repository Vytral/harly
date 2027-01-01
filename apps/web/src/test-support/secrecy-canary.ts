import { randomUUID } from "node:crypto";

import { expect } from "vitest";

/** A string that appears nowhere unless the code under test copied it. */
export function createCanary(label: string): string {
  return `zzcanary-${label}-${randomUUID().slice(0, 8)}`;
}

/**
 * Fail if any of `canaries` reached any of `surfaces`. A surface that is
 * missing fails too: an empty search proves nothing.
 */
export function expectNoCanary(surfaces: Record<string, unknown>, canaries: string[]): void {
  for (const [name, value] of Object.entries(surfaces)) {
    expect(value, `${name} produced nothing to search`).toBeTruthy();
    const text = (typeof value === "string" ? value : JSON.stringify(value)).toLowerCase();
    for (const canary of canaries) {
      expect(text.includes(canary.toLowerCase()), `${canary} leaked into ${name}`).toBe(false);
    }
  }
}
