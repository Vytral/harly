/**
 * A new candidate-facing route, action, email kind or automation action must be
 * registered as a surface or listed in `exempt.ts` with a reason.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { registeredActionTypes, getAutomationTool } from "@/features/automations/registry";

import { EXEMPT_ACTIONS, EXEMPT_EMAILS, EXEMPT_ROUTES } from "./exempt";
import { surfaces } from "./surfaces";
import type { Coverage } from "./surface";

const SRC = path.resolve(__dirname, "../..");

const files = (folder: string): string[] =>
  existsSync(path.join(SRC, folder))
    ? readdirSync(path.join(SRC, folder), { recursive: true, encoding: "utf8" }).map((file) => `${folder}/${file.split(path.sep).join("/")}`)
    : [];
const read = (file: string) => readFileSync(path.join(SRC, file), "utf8");

const covered = (kind: keyof Coverage) => new Set(surfaces.flatMap((surface) => surface.covers[kind] ?? []));

/** Nothing unaccounted for, nothing registered or excused that is gone. */
function check(found: string[], kind: keyof Coverage, exempt: Record<string, string>) {
  const registered = covered(kind);
  const matches = (key: string, item: string) => (key.endsWith("/") || key.endsWith("#") ? item.startsWith(key) : item === key);
  const excused = (item: string) => Object.keys(exempt).some((key) => matches(key, item));
  expect({
    withoutSurfaceOrReason: found.filter((item) => !registered.has(item) && !excused(item)),
    registeredButGone: [...registered].filter((item) => !found.includes(item)),
    exemptButGone: Object.keys(exempt).filter((key) => !found.some((item) => matches(key, item))),
  }).toEqual({ withoutSurfaceOrReason: [], registeredButGone: [], exemptButGone: [] });
  expect(Object.values(exempt).filter((reason) => reason.trim().length < 10)).toEqual([]);
}

describe("every candidate-facing surface is accounted for", () => {
  it("portal, signing and public routes", () => {
    const routes = [
      "app/(portal)",
      "app/(public)",
      "app/sign",
      "app/api/portal",
      "app/api/public",
      "app/api/native-sign",
      "app/schedule",
    ]
      .flatMap(files)
      .filter((file) => /\/(page\.tsx|route\.ts)$/.test(file))
      .map((file) => file.slice("app/".length));
    check(routes, "routes", EXEMPT_ROUTES);
  });

  it("server actions a candidate or visitor can call", () => {
    const actions = [...files("features/portal"), "features/applications/actions.ts", ...files("app/schedule")]
      // `admin-actions` are the recruiter's, behind the dashboard session.
      .filter((file) => /actions\.ts$/.test(file) && !file.endsWith("admin-actions.ts"))
      .flatMap((file) =>
        [...read(file).matchAll(/^export async function (\w+)/gm)].map(
          (match) => `${file.replace(/^features\//, "").slice(0, -".ts".length)}#${match[1]}`,
        ),
      );
    check(actions, "actions", EXEMPT_ACTIONS);
  });

  it("email kinds", () => {
    const processor = read("lib/email/outbox-processor.ts");
    const kinds = new Set([...processor.matchAll(/^\s+case "([a-z_]+(?:\.[a-z_]+)+)":/gm)].map((match) => match[1]!));
    // One file per kind, once the processor is split.
    for (const file of files("lib/email/kinds")) {
      const name = path.basename(file, ".ts");
      // Every kind has a dotted name; the other files are shared helpers.
      if (file.endsWith(".ts") && name.includes(".") && !name.endsWith(".test")) kinds.add(name);
    }
    expect(kinds.size).toBeGreaterThan(15);
    check([...kinds], "emails", EXEMPT_EMAILS);
  });

  it("automation actions a candidate can notice", () => {
    const visible = registeredActionTypes().filter(
      (type) => getAutomationTool(type, 1)?.candidateVisible !== false,
    );
    check(visible, "automations", {});
  });
});
