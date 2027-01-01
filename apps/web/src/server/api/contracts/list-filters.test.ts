import { describe, expect, it } from "vitest";
import { z } from "zod";

import { listApplicationsContract } from "./applications";
import { listInterviewsContract } from "./interviews";
import { listOffersContract } from "./offers";
import { apiContracts } from "./registry";
import { listWebhookDeliveriesContract } from "./webhooks";

describe("enumerated list filters", () => {
  it("never accept a free-form status", () => {
    for (const contract of apiContracts) {
      const status = contract.parameters?.query?.shape.status;
      if (!status) continue;
      const value = status instanceof z.ZodOptional ? status.unwrap() : status;
      // A repeated parameter is a list of the same choices.
      const inner = value instanceof z.ZodArray ? value.element : value;
      expect(inner, `${contract.operationId} status`).toBeInstanceOf(z.ZodEnum);
    }
  });

  it.each([
    ["applications", listApplicationsContract, "withdrawn"],
    ["offers", listOffersContract, "expired"],
    ["interviews", listInterviewsContract, "no_show"],
    ["webhook deliveries", listWebhookDeliveriesContract, "dead_letter"],
  ] as const)("%s reject an unknown status and accept a real one", (_name, contract, valid) => {
    const query = contract.parameters.query;
    expect(query.safeParse({ status: "not-a-status" }).success).toBe(false);
    expect(query.safeParse({ status: valid }).success).toBe(true);
    expect(query.safeParse({}).success).toBe(true);
  });
});
