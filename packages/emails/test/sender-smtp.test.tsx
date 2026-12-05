import { strict as assert } from "node:assert";
import { test } from "node:test";

import { createEmailSender } from "../src/sender";

test("an SMTP sender asks its host resolver before connecting and surfaces a refusal", async () => {
  const seen: string[] = [];
  const sender = createEmailSender({
    provider: "smtp",
    from: "Acme <jobs@example.com>",
    host: "internal.example",
    port: 587,
    secure: false,
    resolveHost: async (host) => {
      seen.push(host);
      throw new Error("Mail server host is not allowed.");
    },
  });

  assert.ok(sender?.verify);
  await assert.rejects(() => sender.verify!(), /not allowed/);
  assert.deepEqual(seen, ["internal.example"]);
});
