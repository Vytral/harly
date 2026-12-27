import assert from "node:assert/strict";
import { test } from "node:test";

import { isAutomaticMail } from "../src/inbound/types";

const mail = (from: string, headers: Record<string, string> = {}) =>
  isAutomaticMail({ from, header: (name) => headers[name] });

test("auto replies and delivery reports are automatic", () => {
  assert.equal(mail("ada@example.test", { "auto-submitted": "auto-replied" }), true);
  assert.equal(mail("ada@example.test", { precedence: "auto_reply" }), true);
  assert.equal(mail("ada@example.test", { "x-autoreply": "yes" }), true);
  assert.equal(mail("Mail Delivery <MAILER-DAEMON@mx.example.test>"), true);
  assert.equal(mail("x@example.test", { "content-type": "multipart/report; report-type=delivery-status" }), true);
  assert.equal(mail("x@example.test", { "return-path": "<>" }), true);
});

test("mail a person wrote is not", () => {
  assert.equal(mail("Ada <ada@example.test>"), false);
  assert.equal(mail("ada@example.test", { "auto-submitted": "no", "return-path": "<ada@example.test>" }), false);
});
