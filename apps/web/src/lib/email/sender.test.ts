import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  render: vi.fn(),
  send: vi.fn(),
}));

vi.mock("@react-email/render", () => ({ render: mocks.render }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: mocks.send };
  },
}));

import { createEmailSender } from "@harly/emails";

const options = {
  to: "candidate@example.com",
  subject: "Interview invitation",
  react: null as never,
  messageId: "<outbox-1@harly.local>",
  idempotencyKey: "outbox-1",
};

describe("Resend email sender", () => {
  it("throws when Resend returns an API error instead of marking the email sent", async () => {
    mocks.render.mockResolvedValue("<p>hello</p>");
    mocks.send.mockResolvedValue({
      data: null,
      error: {
        name: "invalid_from_address",
        message: "The from address is not verified",
        statusCode: 422,
      },
    });

    const sender = createEmailSender({
      provider: "resend",
      apiKey: "re_test",
      from: "Harly <invalid@example.com>",
    });

    await expect(sender?.send(options)).rejects.toThrow(
      "Resend rejected email (invalid_from_address): The from address is not verified",
    );
  });

  it("returns Resend's provider message ID on success", async () => {
    mocks.render.mockResolvedValue("<p>hello</p>");
    mocks.send.mockResolvedValue({
      data: { id: "resend-message-1" },
      error: null,
    });

    const sender = createEmailSender({
      provider: "resend",
      apiKey: "re_test",
      from: "Harly <noreply@harly.dev>",
    });

    await expect(sender?.send(options)).resolves.toMatchObject({
      messageId: "resend-message-1",
      from: "Harly <noreply@harly.dev>",
    });
  });

  it("sends a plain-text part and returns it", async () => {
    mocks.send.mockResolvedValue({ data: { id: "resend-message-2" }, error: null });
    const sender = createEmailSender({
      provider: "resend",
      apiKey: "re_test",
      from: "Harly <noreply@harly.dev>",
    });

    const result = await sender?.send({
      ...options,
      react: createElement("p", null, "Hello there"),
      headers: { "List-Unsubscribe": "<https://example.com/u>" },
    });

    const sent = mocks.send.mock.calls.at(-1)?.[0] as { html: string; text: string };
    expect(sent.html).toContain("<p>Hello there</p>");
    expect(sent.text).toContain("Hello there");
    expect(sent.text).not.toContain("<p>");
    expect(mocks.send.mock.calls.at(-1)?.[0]).toMatchObject({
      headers: { "List-Unsubscribe": "<https://example.com/u>" },
    });
    expect(result?.text).toBe(sent.text);
  });
});
