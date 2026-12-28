import { describe, expect, it } from "vitest";

import { CATALOG } from "../catalog/generated/client";
import { ACTION_ENTRIES } from "../catalog/generated/index";
import { ACTION_TYPES } from "../schema";
import { ACTION_RULES, FIELD_RULES, TRIGGER_FILTER_RULES } from "./rules";

type Shaped = { shape?: Record<string, unknown>; _zod?: { def?: { in?: Shaped; innerType?: Shaped } } };

/** Every input name an action is known by: its schema, its form and its manifest. */
function inputsOf(entry: (typeof ACTION_ENTRIES)[number]): string[] {
  let schema = entry.schema as unknown as Shaped | undefined;
  while (schema && !schema.shape) schema = schema._zod?.def?.in ?? schema._zod?.def?.innerType;
  expect(schema?.shape, `${entry.id}: its input schema cannot be read`).toBeDefined();
  return [
    ...Object.keys(schema!.shape!),
    ...entry.ui.config.map((field) => field.key),
    ...entry.manifest.inputs.map((input) => input.name),
  ];
}

describe("portability rules", () => {
  it("cover every action and every one of its inputs", () => {
    for (const type of ACTION_TYPES) expect(ACTION_RULES, `${type} has no portability rules`).toHaveProperty(type);
    for (const entry of ACTION_ENTRIES) {
      const missing = inputsOf(entry).filter((key) => !Object.hasOwn(ACTION_RULES[entry.id as never], key));
      expect(missing, `${entry.id}: say in portability/rules.ts what these inputs mean elsewhere`).toEqual([]);
    }
  });

  it("cover every condition field and trigger filter", () => {
    const fields = CATALOG.fields.map((field) => `${field.kind}.${field.path}`);
    expect(fields.filter((field) => !Object.hasOwn(FIELD_RULES, field))).toEqual([]);
    const filters = CATALOG.triggers.flatMap((trigger) => [...(trigger.filters ?? ["jobId"])]);
    expect(filters.filter((key) => !Object.hasOwn(TRIGGER_FILTER_RULES, key))).toEqual([]);
  });
});
