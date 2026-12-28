import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkspaceContextOrNull: vi.fn(),
  getRolePolicy: vi.fn(),
  requirePermission: vi.fn(),
  getWorkspaceAiConfig: vi.fn(),
  buildHarlyTools: vi.fn(),
  buildHarlySystemPromptParts: vi.fn(),
  getWorkspaceKnowledge: vi.fn(),
  validateUIMessages: vi.fn(),
  convertToModelMessages: vi.fn(),
  streamText: vi.fn(),
  toUIMessageStream: vi.fn(() => "ui-stream"),
  createUIMessageStreamResponse: vi.fn(() => new Response("stream")),
  enforceRateLimit: vi.fn(),
  meteredModel: vi.fn(),
  aiLimitReached: vi.fn(),
  persistConversation: vi.fn(),
  assertToolRoutingCoversAllTools: vi.fn(),
  resolveActiveToolGroups: vi.fn(),
  selectActiveToolNames: vi.fn(),
}));

vi.mock("ai", () => ({
  validateUIMessages: mocks.validateUIMessages,
  convertToModelMessages: mocks.convertToModelMessages,
  isStepCount: vi.fn((count) => ({ count })),
  streamText: mocks.streamText,
  toUIMessageStream: mocks.toUIMessageStream,
  createUIMessageStreamResponse: mocks.createUIMessageStreamResponse,
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContextOrNull: mocks.getWorkspaceContextOrNull,
}));
vi.mock("@/features/workspaces/permissions-server", () => ({
  getRolePolicy: mocks.getRolePolicy,
  requirePermission: mocks.requirePermission,
}));
vi.mock("@/lib/ai/config", () => ({ getWorkspaceAiConfig: mocks.getWorkspaceAiConfig }));
vi.mock("@/lib/ai/agent", () => ({ buildHarlyTools: mocks.buildHarlyTools }));
vi.mock("@/lib/ai/agent/system-prompt", () => ({
  buildHarlySystemPromptParts: mocks.buildHarlySystemPromptParts,
}));
vi.mock("@/lib/ai/agent/workspace-knowledge", () => ({
  getWorkspaceKnowledge: mocks.getWorkspaceKnowledge,
  workspaceKnowledgeDetailFor: () => "brief",
}));
vi.mock("@/server/api/ratelimit", () => ({
  enforceRateLimit: mocks.enforceRateLimit,
  enforcePersistentRateLimit: mocks.enforceRateLimit,
  clientIp: () => "203.0.113.7",
}));
vi.mock("@/lib/ai/assistant-branding", () => ({
  getAssistantBranding: vi.fn(async () => ({ assistantName: "Harly AI" })),
}));
vi.mock("@/lib/ai/metered", () => ({ meteredModel: mocks.meteredModel }));
vi.mock("@/lib/ai/budget", () => ({ aiLimitReached: mocks.aiLimitReached }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/features/ai-chat/data", () => ({ persistConversation: mocks.persistConversation }));
vi.mock("@/lib/ai/agent/tool-routing", () => ({
  assertToolRoutingCoversAllTools: mocks.assertToolRoutingCoversAllTools,
  resolveActiveToolGroups: mocks.resolveActiveToolGroups,
  selectActiveToolNames: mocks.selectActiveToolNames,
  TOOL_GROUPS: { automations: ["simulateAutomationProposal"] },
  turnNeedsWriteTools: () => true,
  buildToolGroupLoader: () => ({}),
}));

/** The system prompt as the model reads it (core + per-turn context). */
function systemText(system: unknown): string {
  return Array.isArray(system)
    ? system.map((part: { content: string }) => part.content).join("\n\n")
    : String(system);
}

import { POST } from "./route";

const context = {
  organization: { id: "workspace-1", name: "Harly" },
  user: { id: "user-1", name: "Ada Lovelace" },
  role: "recruiter",
  roleKey: "recruiter",
};
const config = { provider: "openai", modelId: "gpt-test" };
const message = { id: "message-1", role: "user", parts: [{ type: "text", text: "Hello" }] };

function request(body: unknown, signal?: AbortSignal) {
  return new Request("http://localhost/api/ai/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

describe("POST /api/ai/chat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getWorkspaceContextOrNull.mockResolvedValue(context);
    mocks.requirePermission.mockResolvedValue(context);
    mocks.getRolePolicy.mockResolvedValue({
      scope: { jobAccess: "all", departments: [], regions: [] },
    });
    mocks.getWorkspaceAiConfig.mockResolvedValue(config);
    mocks.meteredModel.mockReturnValue("model");
    mocks.buildHarlyTools.mockReturnValue({ lookup: { execute: vi.fn() } });
    mocks.buildHarlySystemPromptParts.mockReturnValue({ core: "system", context: "turn" });
    mocks.getWorkspaceKnowledge.mockResolvedValue(null);
    mocks.validateUIMessages.mockResolvedValue([message]);
    mocks.convertToModelMessages.mockResolvedValue([{ role: "user", content: "Hello" }]);
    mocks.enforceRateLimit.mockResolvedValue({ remaining: 1, resetAt: Date.now() + 60_000 });
    mocks.persistConversation.mockResolvedValue(undefined);
    mocks.assertToolRoutingCoversAllTools.mockReturnValue(undefined);
    mocks.resolveActiveToolGroups.mockReturnValue(new Set(["general"]));
    mocks.selectActiveToolNames.mockReturnValue(["lookup"]);
    mocks.streamText.mockReturnValue({
      usage: Promise.resolve({ inputTokens: 13, outputTokens: 21 }),
      stream: "ui-source-stream",
    });
  });

  it("rejects callers without collaboration permission before reading AI configuration", async () => {
    mocks.requirePermission.mockRejectedValue(new Error("forbidden"));

    const response = await POST(request({ messages: [message] }));

    expect(response.status).toBe(403);
    expect(mocks.getWorkspaceAiConfig).not.toHaveBeenCalled();
  });

  it("rejects scoped roles before constructing workspace-wide AI tools", async () => {
    mocks.getRolePolicy.mockResolvedValue({
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });

    const response = await POST(request({ messages: [message] }));

    expect(response.status).toBe(403);
    expect(mocks.getWorkspaceAiConfig).not.toHaveBeenCalled();
    expect(mocks.buildHarlyTools).not.toHaveBeenCalled();
  });

  it("rejects invalid histories and slides oversized ones instead of 413ing", async () => {
    mocks.validateUIMessages.mockRejectedValue(new Error("invalid message"));

    const invalid = await POST(request({ messages: [{ role: "system", parts: [] }] }));

    expect(invalid.status).toBe(400);
    expect(mocks.streamText).not.toHaveBeenCalled();
  });

  it.each([
    ["an address", { type: "file", mediaType: "text/plain", url: "http://files.example.test/meta" }],
    ["an address with other letters", { type: "file", mediaType: "image/png", url: "HTTPS://files.example.test/a.png" }],
    ["a reasoning file", { type: "reasoning-file", mediaType: "text/plain", url: "http://files.example.test/meta" }],
    ["no address", { type: "file", mediaType: "text/plain" }],
    ["an address inside a steering message", { type: "steering-message", parts: [{ type: "file", mediaType: "text/plain", url: "http://files.example.test/meta" }] }],
  ])("refuses a file given by %s, in any message, before reading AI configuration", async (_label, part) => {
    const earlier = { id: "0", role: "assistant", parts: [part] };
    const response = await POST(request({ messages: [earlier, message] }));

    expect(response.status).toBe(400);
    expect(mocks.getWorkspaceAiConfig).not.toHaveBeenCalled();
    expect(mocks.streamText).not.toHaveBeenCalled();
  });

  it("goes on after a tool whose name contains the word file", async () => {
    const earlier = {
      id: "0",
      role: "assistant",
      parts: [{ type: "tool-candidateProfile", toolCallId: "t1", state: "output-available", input: {}, output: { ok: true } }],
    };
    const response = await POST(request({ messages: [earlier, message] }));

    expect(response.status).toBe(200);
    expect(mocks.streamText).toHaveBeenCalledOnce();
  });

  it("trims an over-long history to the window and keeps the newest message", async () => {
    mocks.validateUIMessages.mockResolvedValue([message]);
    const history = Array.from({ length: 41 }, (_, index) => ({
      ...message,
      id: `m-${index}`,
    }));
    const response = await POST(request({ messages: history }));

    expect(response.status).toBe(200);
    const sent = mocks.validateUIMessages.mock.calls[0]![0] as {
      messages: Array<{ id: string }>;
    };
    expect(sent.messages.length).toBeLessThanOrEqual(40);
    expect(sent.messages[sent.messages.length - 1]!.id).toBe("m-40");
  });

  it("still 413s a single message that alone exceeds the history budget", async () => {
    const huge = {
      ...message,
      parts: [{ type: "text", text: "x".repeat(100_001) }],
    };
    const response = await POST(request({ messages: [huge] }));

    expect(response.status).toBe(413);
    expect(mocks.streamText).not.toHaveBeenCalled();
  });

  it("accepts the extra keys the AI SDK v6 client sends (id, trigger, messageId) instead of 400ing", async () => {
    const response = await POST(
      request({
        id: "chat-1",
        messages: [message],
        trigger: "submit",
        messageId: "m-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.validateUIMessages).toHaveBeenCalledWith({
      messages: [message],
      tools: { lookup: { execute: expect.any(Function) } },
    });
  });

  it("passes the active candidate context to tools and the system prompt", async () => {
    const candidateId = "6a5346f8-d3e6-4b2e-9d12-da950cc40274";
    const response = await POST(
      request({ messages: [message], candidateId }),
    );

    expect(response.status).toBe(200);
    expect(mocks.buildHarlyTools).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      userId: "user-1",
      activeCandidateId: candidateId,
      mentionedCandidateIds: [],
    });
    expect(mocks.buildHarlySystemPromptParts).toHaveBeenCalledWith(
      expect.objectContaining({ activeCandidateId: candidateId }),
    );
  });

  it("says the monthly limit is reached before calling the model", async () => {
    mocks.aiLimitReached.mockResolvedValueOnce(true);
    const response = await POST(request({ messages: [message] }));
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "limitReached", reason: "ai_limit" });
    expect(mocks.streamText).not.toHaveBeenCalled();
  });

  it("validates messages and propagates cancellation, usage, and both rate-limit scopes", async () => {
    const controller = new AbortController();
    const chatRequest = request({ messages: [message] }, controller.signal);
    const response = await POST(chatRequest);
    await Promise.resolve();

    expect(response.status).toBe(200);
    expect(mocks.validateUIMessages).toHaveBeenCalledWith({
      messages: [message],
      tools: { lookup: { execute: expect.any(Function) } },
    });
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith(
      "ai-chat:workspace:workspace-1",
      { limit: 40, windowMs: 60_000 },
    );
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith(
      "ai-chat:user:workspace-1:user-1",
      { limit: 12, windowMs: 60_000 },
    );
    expect(mocks.streamText).toHaveBeenCalledWith(expect.objectContaining({
      abortSignal: chatRequest.signal,
      maxOutputTokens: 3_072,
      messages: [{ role: "user", content: "Hello" }],
    }));
    // Usage is recorded per step by the metered model (lib/ai/metered.test.ts).
    expect(mocks.meteredModel).toHaveBeenCalledWith(config, {
      surface: "chat",
      workspaceId: "workspace-1",
      userId: "user-1",
      grant: { admitted: false },
    });
    expect(mocks.toUIMessageStream).toHaveBeenCalledWith(
      expect.objectContaining({
        stream: "ui-source-stream",
        originalMessages: [message],
        onEnd: expect.any(Function),
      }),
    );
    expect(mocks.createUIMessageStreamResponse).toHaveBeenCalledWith(
      expect.objectContaining({ consumeSseStream: expect.any(Function) }),
    );
  });

  it("narrows the tool set via the routing gateway and keeps it on every step", async () => {
    mocks.resolveActiveToolGroups.mockReturnValue(new Set(["general", "candidates"]));
    mocks.selectActiveToolNames.mockReturnValue(["lookup"]);

    const response = await POST(request({ messages: [message] }));

    expect(response.status).toBe(200);
    expect(mocks.assertToolRoutingCoversAllTools).toHaveBeenCalledWith(["lookup"]);
    expect(mocks.resolveActiveToolGroups).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Hello", intent: expect.any(String) }),
    );
    expect(mocks.selectActiveToolNames).toHaveBeenCalledWith(["lookup"], expect.any(Set), {
      includeWrites: true,
    });

    const call = mocks.streamText.mock.calls[0]![0];
    expect(call.activeTools).toEqual(["lookup"]);
    expect(typeof call.prepareStep).toBe("function");
    await expect(call.prepareStep({ stepNumber: 1, messages: [] })).resolves.toEqual({});
    await expect(call.prepareStep({ stepNumber: 2, messages: [] })).resolves.toEqual({});
  });

  it("puts the stable core first with an Anthropic cache breakpoint and the per-turn context last", async () => {
    await POST(request({ messages: [message] }));

    const call = mocks.streamText.mock.calls[0]![0];
    expect(call.instructions).toEqual([
      {
        role: "system",
        content: "system",
        providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
      },
      { role: "system", content: "turn" },
    ]);
    expect(call.providerOptions).toEqual({
      anthropic: { cacheControl: { type: "ephemeral" } },
    });
  });

  it("gives automation builds a larger bounded orchestration budget", async () => {
    const automationMessage = {
      ...message,
      parts: [{ type: "text", text: "Quiero crear una automatización cuando postule un candidato." }],
    };
    const response = await POST(request({ messages: [automationMessage] }));

    expect(response.status).toBe(200);
    expect(mocks.streamText).toHaveBeenCalledWith(expect.objectContaining({
      maxOutputTokens: 6_144,
    }));
    expect(mocks.streamText.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      stopWhen: { count: 16 },
    }));
  });

  it("slides the history window instead of 413ing a long conversation", async () => {
    const big = (id: string) => ({
      id,
      role: "assistant" as const,
      parts: [{ type: "text", text: `x`.repeat(30_000) }],
    });
    const history = [big("m-1"), big("m-2"), big("m-3"), big("m-4"), message];
    const response = await POST(request({ messages: history }));

    expect(response.status).toBe(200);
    const sent = mocks.validateUIMessages.mock.calls[0]![0] as {
      messages: Array<{ id: string }>;
    };
    // Oldest turns dropped, newest (the current request) always kept.
    expect(sent.messages.length).toBeLessThan(history.length);
    expect(sent.messages[sent.messages.length - 1]!.id).toBe("message-1");
  });

  it("drops tool calls left without output by a cut request so the conversation can continue", async () => {
    const history = [
      message,
      {
        id: "message-2",
        role: "assistant",
        parts: [
          {
            type: "tool-simulateAutomationProposal",
            toolCallId: "call-done",
            state: "output-available",
            input: { proposalId: "p1" },
            output: { ok: true },
          },
          {
            type: "tool-simulateAutomationProposal",
            toolCallId: "call-dangling",
            state: "input-available",
            input: { proposalId: "p2" },
          },
        ],
      },
      { ...message, id: "message-3", parts: [{ type: "text", text: "Continua" }] },
    ];
    const response = await POST(request({ messages: history }));

    expect(response.status).toBe(200);
    expect(mocks.validateUIMessages).toHaveBeenCalledWith({
      messages: [
        history[0],
        {
          id: "message-2",
          role: "assistant",
          parts: [
            {
              type: "tool-simulateAutomationProposal",
              toolCallId: "call-done",
              state: "output-available",
              input: { proposalId: "p1" },
              output: { ok: true },
            },
          ],
        },
        history[2],
      ],
      tools: { lookup: { execute: expect.any(Function) } },
    });
  });
});


describe("POST /api/ai/chat with candidate anonymization on", () => {
  const candidateId = "6a5346f8-d3e6-4b2e-9d12-da950cc40274";

  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.getWorkspaceContextOrNull.mockResolvedValue(context);
    mocks.requirePermission.mockResolvedValue(context);
    mocks.getRolePolicy.mockResolvedValue({
      scope: { jobAccess: "all", departments: [], regions: [] },
    });
    mocks.getWorkspaceAiConfig.mockResolvedValue({ ...config, resumeAnonymization: true });
    mocks.meteredModel.mockReturnValue("model");
    mocks.buildHarlyTools.mockReturnValue({ lookup: { execute: vi.fn() } });
    mocks.getWorkspaceKnowledge.mockResolvedValue(null);
    mocks.validateUIMessages.mockResolvedValue([message]);
    mocks.convertToModelMessages.mockResolvedValue([{ role: "user", content: "Hello" }]);
    mocks.enforceRateLimit.mockResolvedValue({ remaining: 1, resetAt: Date.now() + 60_000 });
    mocks.persistConversation.mockResolvedValue(undefined);
    mocks.assertToolRoutingCoversAllTools.mockReturnValue(undefined);
    mocks.resolveActiveToolGroups.mockReturnValue(new Set(["general"]));
    mocks.selectActiveToolNames.mockReturnValue(["lookup"]);
    mocks.streamText.mockReturnValue({
      usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
      stream: "ui-source-stream",
    });
    // Render the real system prompt so the assertion covers what the model reads.
    const actual = await vi.importActual<typeof import("@/lib/ai/agent/system-prompt")>(
      "@/lib/ai/agent/system-prompt",
    );
    mocks.buildHarlySystemPromptParts.mockImplementation(actual.buildHarlySystemPromptParts);
  });

  it("keeps the active candidate's name out of the system prompt", async () => {
    const response = await POST(
      request({
        messages: [message],
        candidateId,
        surfaceContext: {
          kind: "candidate",
          label: "Jane Doe",
          path: `/dashboard/candidates/${candidateId}`,
        },
      }),
    );

    expect(response.status).toBe(200);
    const system = systemText(mocks.streamText.mock.calls[0]![0].instructions);
    expect(system).not.toContain("Jane Doe");
    expect(system).not.toContain("Jane");
    expect(system).toContain("Active workspace surface: Candidate profile");
    expect(system).toContain(candidateId);
  });

  it("does not trust a client label that smuggles a name through a section path", async () => {
    await POST(
      request({
        messages: [message],
        surfaceContext: {
          kind: "section",
          label: "Jane Doe pipeline",
          path: "/dashboard/candidates/jane-doe",
        },
      }),
    );

    const system = systemText(mocks.streamText.mock.calls[0]![0].instructions);
    expect(system).not.toContain("Jane");
    expect(system).not.toContain("jane-doe");
  });

  it("keeps the surface label when anonymization is off", async () => {
    mocks.getWorkspaceAiConfig.mockResolvedValue({ ...config, resumeAnonymization: false });
    await POST(
      request({
        messages: [message],
        candidateId,
        surfaceContext: {
          kind: "candidate",
          label: "Jane Doe",
          path: `/dashboard/candidates/${candidateId}`,
        },
      }),
    );

    const system = systemText(mocks.streamText.mock.calls[0]![0].instructions);
    expect(system).toContain("Jane Doe");
  });

  it("never replays a raw tool error from an earlier turn to the model", async () => {
    const history = [
      message,
      {
        id: "message-2",
        role: "assistant",
        parts: [
          {
            type: "tool-sendCandidateEmail",
            toolCallId: "call-err",
            state: "output-error",
            input: { candidateId },
            errorText: "Email to Jane Doe failed at jane.doe@example.com",
          },
        ],
      },
      { ...message, id: "message-3", parts: [{ type: "text", text: "Retry" }] },
    ];
    mocks.validateUIMessages.mockResolvedValue(history);

    const response = await POST(request({ messages: history }));

    expect(response.status).toBe(200);
    const sent = JSON.stringify(mocks.convertToModelMessages.mock.calls[0]![0]);
    expect(sent).not.toContain("Jane");
    expect(sent).not.toContain("jane.doe@example.com");
  });
});

describe("POST /api/ai/chat in the public demo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DEMO_MODE = "true";
    process.env.DEMO_AI_API_KEY = "sk-test-demo";
    mocks.getWorkspaceContextOrNull.mockResolvedValue(context);
    mocks.requirePermission.mockResolvedValue(context);
    mocks.getRolePolicy.mockResolvedValue({
      scope: { jobAccess: "all", departments: [], regions: [] },
    });
    mocks.getWorkspaceAiConfig.mockResolvedValue(config);
    mocks.meteredModel.mockReturnValue("model");
    mocks.buildHarlyTools.mockReturnValue({
      lookup: { execute: vi.fn() },
      sendCandidateEmail: {},
      applyAutomationProposal: {},
    });
    mocks.buildHarlySystemPromptParts.mockReturnValue({ core: "system", context: "turn" });
    mocks.getWorkspaceKnowledge.mockResolvedValue(null);
    mocks.validateUIMessages.mockResolvedValue([message]);
    mocks.convertToModelMessages.mockResolvedValue([{ role: "user", content: "Hello" }]);
    mocks.enforceRateLimit.mockResolvedValue({ remaining: 1, resetAt: Date.now() + 60_000 });
    mocks.resolveActiveToolGroups.mockReturnValue(new Set(["general"]));
    mocks.selectActiveToolNames.mockReturnValue(undefined);
    mocks.streamText.mockReturnValue({
      usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
      stream: "ui-source-stream",
    });
  });

  afterEach(() => {
    delete process.env.DEMO_MODE;
    delete process.env.DEMO_AI_API_KEY;
  });

  it("enforces a per-IP budget before spending the daily AI budget", async () => {
    mocks.enforceRateLimit.mockImplementation(async (key: string) => {
      if (key.startsWith("demo-ai:chat:ip:")) throw new Error("limited");
      return { remaining: 1 };
    });

    const response = await POST(request({ messages: [message] }));

    expect(response.status).toBe(429);
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith(
      "demo-ai:chat:ip:min:203.0.113.7",
      expect.objectContaining({ limit: 6 }),
    );
    expect(mocks.getWorkspaceAiConfig).not.toHaveBeenCalled();
  });

  it("resolves demo config without spending the daily budget up front", async () => {
    await POST(request({ messages: [message] }));

    expect(mocks.getWorkspaceAiConfig).toHaveBeenCalledWith("workspace-1", {
      consumeDemoBudget: false,
    });
  });

  it("spends the daily budget only after validation and the per-user limits", async () => {
    mocks.validateUIMessages.mockRejectedValue(new Error("bad"));

    const invalid = await POST(request({ messages: [message] }));

    expect(invalid.status).toBe(400);
    expect(mocks.enforceRateLimit).not.toHaveBeenCalledWith("demo-ai:daily", expect.anything());
  });

  it("reports an exhausted demo budget instead of pointing visitors to Settings", async () => {
    mocks.enforceRateLimit.mockImplementation(async (key: string) => {
      if (key === "demo-ai:daily") throw new Error("limited");
      return { remaining: 1 };
    });

    const response = await POST(request({ messages: [message] }));

    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({ reason: "demo_budget_exhausted" });
    expect(mocks.streamText).not.toHaveBeenCalled();
  });

  it("says demo AI is unavailable when no demo key is configured", async () => {
    mocks.getWorkspaceAiConfig.mockResolvedValue(null);

    const response = await POST(request({ messages: [message] }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ reason: "demo_ai_unavailable" });
  });

  it("strips blocked tools and tightens step/output budgets", async () => {
    const response = await POST(request({ messages: [message] }));

    expect(response.status).toBe(200);
    const options = mocks.streamText.mock.calls[0][0];
    expect(Object.keys(options.tools)).toEqual(["lookup"]);
    expect(options.stopWhen).toEqual({ count: 6 });
    expect(options.maxOutputTokens).toBe(1_536);
    expect(systemText(options.instructions)).toContain("## Public demo");
  });
});
