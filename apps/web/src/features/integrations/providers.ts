import "server-only";

import { ImapFlow } from "imapflow";

import { createEmailSender } from "@harly/emails";

import { IntegrationHttpError } from "@/features/integrations/health/model";
import type { IntegrationStatuses } from "@/features/workspaces/integrations-registry";
import { probeCaptchaSecret } from "@/lib/captcha";
import { ME_API_VERSION } from "@/lib/cal/client";
import { getWorkspaceCalConfig } from "@/lib/cal/config";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { judgeCandidateWithAI } from "@/lib/ai/surfaces/score-candidate";
import { getWorkspaceEmailConfig } from "@/lib/email/config";
import { getWorkspaceEsignConfig } from "@/lib/esign/config";
import { listCalendars as listGoogleCalendars } from "@/lib/gcal/client";
import { getWorkspaceGCalConfig } from "@/lib/gcal/config";
import { getWorkspaceJitsiConfig } from "@/lib/jitsi/config";
import { getMailboxConfig } from "@/lib/mailbox/config";
import { pinMailHost } from "@/lib/mailbox/host-policy";
import { getWorkspaceChatConfig } from "@/lib/notify/config";
import { listCalendars as listOutlookCalendars } from "@/lib/outlook/client";
import { getWorkspaceOutlookConfig } from "@/lib/outlook/config";
import { createSlackClient } from "@/lib/slack/client";
import { getWorkspaceSlackConfig } from "@/lib/slack/config";
import { safeFetchHttp, safeFetchWebhook } from "@/lib/ssrf";
import { postTeams, TEAMS_EMPTY_MESSAGE } from "@/server/notify/teams";
import { getTelegramBotInfo } from "@/lib/telegram/client";
import { getWorkspaceTelegramConfig } from "@/lib/telegram/config";
import { zoomFetch } from "@/lib/zoom/client";
import { SAMPLE_CRITERIA, SAMPLE_INPUT } from "@/features/ai-usage/sample";

import type { IntegrationKey } from "./catalog";
import { isAiUsable } from "@/lib/ai/availability-shared";

/**
 * The server half of every manifest in `catalog.ts`: what the settings say
 * about the connection, and a check that reaches the provider without sending
 * anything to anybody. Checks only read; hosts a workspace typed go through the
 * same SSRF guards as real traffic.
 */
export type IntegrationProvider = {
  /** `account` is shown to administrators: an address, a team or a host. */
  describe: (statuses: IntegrationStatuses) => { configured: boolean; account: string | null };
  /** Resolves when the provider accepts the saved settings; throws otherwise. */
  probe: (workspaceId: string) => Promise<ProbeResult>;
  /** The provider client already writes this check into the health record. */
  recordsHealth?: true;
};

export type ProbeResult = "ok" | "sending_only" | "refused" | "not_connected";

const TIMEOUT_MS = 8_000;
const timeout = () => AbortSignal.timeout(TIMEOUT_MS);

function host(url: string | null | undefined): string | null {
  return url && URL.canParse(url) ? new URL(url).host : null;
}

function expectOk(response: Response): ProbeResult {
  if (!response.ok) throw new IntegrationHttpError(`HTTP ${response.status}`, response.status);
  return "ok";
}

export const INTEGRATION_PROVIDERS: Record<IntegrationKey, IntegrationProvider> = {
  zoom: {
    describe: ({ zoom }) => ({
      configured: zoom.installationState === "installed",
      account: zoom.accountEmail,
    }),
    probe: async (workspaceId) => {
      await zoomFetch(workspaceId, "/v2/users/me");
      return "ok";
    },
    recordsHealth: true,
  },
  gcal: {
    describe: ({ gcal }) => ({ configured: gcal.enabled && gcal.hasRefreshToken, account: gcal.accountEmail }),
    probe: async (workspaceId) => {
      const config = await getWorkspaceGCalConfig(workspaceId);
      if (!config) return "not_connected";
      await listGoogleCalendars(config.oauth2Client);
      return "ok";
    },
  },
  outlook: {
    describe: ({ outlook }) => ({ configured: outlook.enabled, account: outlook.accountEmail }),
    probe: async (workspaceId) => {
      const config = await getWorkspaceOutlookConfig(workspaceId);
      if (!config) return "not_connected";
      await listOutlookCalendars(config.accessToken);
      return "ok";
    },
  },
  slack: {
    describe: ({ slack }) => ({ configured: slack.enabled, account: slack.teamName }),
    probe: async (workspaceId) => {
      const config = await getWorkspaceSlackConfig(workspaceId);
      if (!config) return "not_connected";
      await createSlackClient(config.botToken, TIMEOUT_MS).auth.test();
      return "ok";
    },
  },
  telegram: {
    describe: ({ telegram }) => ({
      configured: telegram.hasToken,
      account: telegram.botUsername ? `@${telegram.botUsername}` : null,
    }),
    probe: async (workspaceId) => {
      const config = await getWorkspaceTelegramConfig(workspaceId);
      if (!config) return "not_connected";
      await getTelegramBotInfo(config.botToken);
      return "ok";
    },
  },
  jitsi: {
    describe: ({ jitsi }) => ({
      configured: jitsi.enabled && Boolean(jitsi.baseUrl),
      account: host(jitsi.baseUrl),
    }),
    probe: async (workspaceId) => {
      const config = await getWorkspaceJitsiConfig(workspaceId);
      if (!config) return "not_connected";
      return expectOk(await safeFetchWebhook(config.baseUrl, { method: "GET", signal: timeout() }));
    },
  },
  docuseal: {
    describe: ({ docuseal }) => ({
      configured: docuseal.enabled && docuseal.hasToken,
      account: host(docuseal.url),
    }),
    probe: async (workspaceId) => {
      const config = await getWorkspaceEsignConfig(workspaceId);
      if (!config) return "not_connected";
      return expectOk(
        await safeFetchHttp(`${config.apiUrl}/templates?limit=1`, {
          headers: { "X-Auth-Token": config.apiToken, Accept: "application/json" },
          redirect: "manual",
          signal: timeout(),
        }),
      );
    },
  },
  ai: {
    describe: ({ ai }) => ({
      configured: isAiUsable(ai),
      account: ai.provider && ai.modelId ? `${ai.provider} / ${ai.modelId}` : ai.provider,
    }),
    // A made-up person against made-up criteria: no record of the workspace is read.
    probe: async (workspaceId) => {
      const config = await getWorkspaceAiConfig(workspaceId);
      if (!config) return "not_connected";
      await judgeCandidateWithAI(config, SAMPLE_INPUT, SAMPLE_CRITERIA, {
        workspaceId,
        surface: "connection_test",
        grant: { admitted: true },
      });
      return "ok";
    },
    recordsHealth: true,
  },
  cal: {
    describe: ({ cal }) => ({ configured: cal.enabled, account: null }),
    probe: async (workspaceId) => {
      const config = await getWorkspaceCalConfig(workspaceId);
      if (!config) return "not_connected";
      return expectOk(
        await safeFetchHttp(`${config.baseUrl.replace(/\/$/, "")}/me`, {
          headers: { Authorization: `Bearer ${config.apiKey}`, "cal-api-version": ME_API_VERSION },
          signal: timeout(),
        }),
      );
    },
  },
  discord: {
    describe: ({ chat }) => ({
      configured: chat.enabled && chat.provider === "discord" && chat.hasWebhook,
      account: null,
    }),
    probe: async (workspaceId) => {
      const config = await getWorkspaceChatConfig(workspaceId);
      if (!config || config.provider !== "discord") return "not_connected";
      // Reading a webhook describes it; only a POST would write to the channel.
      return expectOk(await safeFetchHttp(config.webhookUrl, { method: "GET", signal: timeout() }));
    },
  },
  teams: {
    describe: ({ chat }) => ({
      configured: chat.enabled && chat.provider === "teams" && chat.hasWebhook,
      account: null,
    }),
    probe: async (workspaceId) => {
      const config = await getWorkspaceChatConfig(workspaceId);
      if (!config || config.provider !== "teams") return "not_connected";
      // The flow only answers a POST. One with no card writes nothing to the channel.
      return expectOk(await postTeams(config.webhookUrl, TEAMS_EMPTY_MESSAGE, { signal: timeout() }));
    },
  },
  email: {
    describe: ({ email }) => ({
      configured: email.enabled && Boolean(email.provider),
      account: email.provider === "smtp" && email.smtpUser ? email.smtpUser : email.from,
    }),
    probe: async (workspaceId) => {
      const config = await getWorkspaceEmailConfig(workspaceId);
      if (!config) return "not_connected";
      if (config.provider === "smtp") {
        await createEmailSender(config)!.verify!();
        return "ok";
      }
      const response = await safeFetchHttp("https://api.resend.com/domains", {
        headers: { Authorization: `Bearer ${config.apiKey}` },
        signal: timeout(),
      });
      // A key that may only send cannot list domains, and is a good key.
      if (!response.ok && (await response.text()).includes("restricted_api_key")) return "sending_only";
      return expectOk(response);
    },
  },
  mailbox: {
    describe: ({ mailbox }) => ({ configured: mailbox.enabled, account: mailbox.address }),
    probe: async (workspaceId) => {
      const config = await getMailboxConfig(workspaceId);
      if (!config) return "not_connected";
      const imap = await pinMailHost(config.imap.host);
      const client = new ImapFlow({
        host: imap.host,
        servername: imap.servername,
        port: config.imap.port,
        secure: config.imap.tls,
        auth: { user: config.imap.user, pass: config.imap.password },
        logger: false,
        connectionTimeout: TIMEOUT_MS,
        greetingTimeout: TIMEOUT_MS,
        socketTimeout: TIMEOUT_MS,
      });
      // Without a listener a socket error would take the process down.
      client.on("error", () => undefined);
      try {
        await client.connect();
      } finally {
        await client.logout().catch(() => undefined);
      }
      const { default: nodemailer } = await import("nodemailer");
      const smtp = await pinMailHost(config.smtp.host);
      await nodemailer
        .createTransport({
          host: smtp.host,
          tls: { servername: smtp.servername },
          port: config.smtp.port,
          secure: config.smtp.tls,
          auth: { user: config.smtp.user, pass: config.smtp.password },
          connectionTimeout: TIMEOUT_MS,
          greetingTimeout: TIMEOUT_MS,
          socketTimeout: TIMEOUT_MS,
        })
        .verify();
      return "ok";
    },
  },
  captcha: {
    describe: ({ captcha }) => ({
      configured: Boolean(
        captcha.enabled && captcha.provider && captcha.providers[captcha.provider].hasSecretKey,
      ),
      account: captcha.provider,
    }),
    probe: (workspaceId) => probeCaptchaSecret(workspaceId),
  },
};
