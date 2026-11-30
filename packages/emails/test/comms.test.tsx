import React from "react";

import { strict as assert } from "node:assert";
import { test } from "node:test";
import { render } from "@react-email/render";

import { emailTranslator, overlayCatalog } from "../src/i18n";
import { PrivacyRequestReceived, privacyRequestReceivedSubject } from "../src/templates/PrivacyRequestReceived";
import { CustomTemplateEmail } from "../src/templates/CustomTemplateEmail";
import { safeAccentColor } from "../src/templates/WorkspaceLayout";
import { parseResendDeliveryEvent, peekResendEventType } from "../src/inbound/resend-events";

test("the workspace layout shows the brand color and social links", async () => {
  const html = await render(
    <CustomTemplateEmail
      bodyHtml="<p>Hi</p>"
      companyName="Acme"
      accentColor="#1A8F5A"
      socialLinks={[
        { platform: "linkedin", url: "https://www.linkedin.com/company/acme" },
        { platform: "x", url: "javascript:alert(1)" },
      ]}
    />,
  );
  assert.match(html, /border-top:4px solid #1A8F5A/i);
  assert.ok(html.includes("https://www.linkedin.com/company/acme"));
  assert.ok(html.includes(">Linkedin<"));
  // A link that is not http(s) never reaches the email.
  assert.ok(!html.includes("javascript:"));
});

test("an unsafe brand color is ignored instead of written into a style", () => {
  assert.equal(safeAccentColor("#fff"), "#fff");
  assert.equal(safeAccentColor("red; background:url(x)"), undefined);
  assert.equal(safeAccentColor(null), undefined);
});

test("the privacy request acknowledgement renders in every language and names the company", async () => {
  for (const locale of ["en", "es", "pt-BR", "de", "fr", "nl-NL"]) {
    const html = await render(<PrivacyRequestReceived locale={locale} candidateName="Ava" companyName="Acme" />);
    assert.ok(html.includes("Acme"), locale);
    assert.ok(html.includes("Ava"), locale);
    assert.ok(!html.includes("privacyRequest."), locale);
    assert.ok(privacyRequestReceivedSubject({ companyName: "Acme", locale }).includes("Acme"), locale);
  }
});

test("a key missing from a language shows in English instead of as its key", () => {
  const english = { offer: { heading: "Your offer", body: "Details" }, footer: "Sent by Harly" };
  const spanish = { offer: { heading: "Tu oferta" } };
  assert.deepEqual(overlayCatalog(english, spanish), {
    offer: { heading: "Tu oferta", body: "Details" },
    footer: "Sent by Harly",
  });
  // A key that is translated stays translated in the real catalogs.
  assert.notEqual(emailTranslator("es")("offerWithdrawn.heading"), emailTranslator("en")("offerWithdrawn.heading"));
});

test("Resend bounce and complaint events are parsed, everything else is ignored", () => {
  const bounce = JSON.stringify({
    type: "email.bounced",
    created_at: "2026-03-01T10:00:00.000Z",
    data: {
      email_id: "re_123",
      to: ["gone@example.com"],
      bounce: { type: "Permanent", subType: "General", message: "mailbox does not exist" },
    },
  });
  const event = parseResendDeliveryEvent(bounce);
  assert.equal(event?.kind, "bounced");
  assert.equal(event?.providerMessageId, "re_123");
  assert.deepEqual(event?.recipients, ["gone@example.com"]);
  assert.equal(event?.permanent, true);
  assert.match(event?.detail ?? "", /Permanent: General: mailbox does not exist/);

  const transient = JSON.stringify({
    type: "email.bounced",
    data: { email_id: "re_1", to: ["full@example.com"], bounce: { type: "Transient", subType: "MailboxFull" } },
  });
  assert.equal(parseResendDeliveryEvent(transient)?.permanent, false);

  const complaint = JSON.stringify({ type: "email.complained", data: { email_id: "re_2", to: "x@example.com" } });
  assert.equal(parseResendDeliveryEvent(complaint)?.kind, "complained");
  assert.equal(parseResendDeliveryEvent(complaint)?.permanent, true);

  assert.equal(parseResendDeliveryEvent(JSON.stringify({ type: "email.delivered", data: { email_id: "re_3" } })), null);
  assert.equal(parseResendDeliveryEvent(JSON.stringify({ type: "email.bounced", data: {} })), null);
  assert.equal(parseResendDeliveryEvent("not json"), null);
  assert.equal(peekResendEventType(bounce), "email.bounced");
  assert.equal(peekResendEventType("nope"), null);
});
