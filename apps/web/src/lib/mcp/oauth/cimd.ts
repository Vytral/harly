import "server-only";

import { isBlockedHost, safeFetchHttp } from "@/lib/ssrf";

import { MAX_REDIRECT_URIS, validateRedirectUriForRegistration } from "./redirect";

/**
 * Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document):
 * the client_id is an https URL; we fetch the JSON it serves and treat it as
 * the client's registration. The URL is attacker-chosen, so the fetch goes
 * through the SSRF-safe pinned transport, never follows redirects, is size and
 * time bounded, and the document must name itself.
 */

export const CIMD_MAX_BYTES = 64 * 1024;
export const CIMD_TIMEOUT_MS = 5_000;

export type ClientMetadata = {
  clientId: string;
  name: string;
  redirectUris: string[];
  logoUri: string | null;
  clientUri: string | null;
};

export class ClientMetadataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClientMetadataError";
  }
}

export function isCimdClientId(clientId: string): boolean {
  return clientId.startsWith("https://");
}

/** Syntactic + host checks that need no network. Throws ClientMetadataError. */
export function assertValidCimdClientId(clientId: string): URL {
  if (clientId.length > 2048) throw new ClientMetadataError("client_id URL is too long");
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    throw new ClientMetadataError("client_id is not a valid URL");
  }
  if (url.protocol !== "https:") throw new ClientMetadataError("client_id URL must use https");
  if (url.username || url.password) throw new ClientMetadataError("client_id URL must not contain credentials");
  if (url.hash) throw new ClientMetadataError("client_id URL must not contain a fragment");
  if (url.pathname === "/" || url.pathname === "") {
    throw new ClientMetadataError("client_id URL must include a path");
  }
  if (url.pathname.split("/").some((segment) => segment === "." || segment === "..")) {
    throw new ClientMetadataError("client_id URL must not contain dot segments");
  }
  if (url.port && url.port !== "443") throw new ClientMetadataError("client_id URL must use the default https port");
  if (isBlockedHost(url.hostname)) throw new ClientMetadataError("client_id host is not allowed");
  // Bare IP literals have no reputation to display; require a DNS name.
  if (/^[\d.]+$/.test(url.hostname) || url.hostname.startsWith("[")) {
    throw new ClientMetadataError("client_id host must be a domain name");
  }
  // Must round-trip: guards against normalisation tricks (case, dot segments).
  if (url.href !== clientId) throw new ClientMetadataError("client_id URL must be in canonical form");
  return url;
}

function optionalHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * An optional list of grant/response types. When present it must be a
 * non-empty array of non-empty strings naming `required`; other (unsupported)
 * entries are allowed and ignored.
 */
function assertTypeList(value: unknown, field: string, required: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === "string" && v.length > 0)) {
    throw new ClientMetadataError(`${field} must be a non-empty array of non-empty strings`);
  }
  if (!value.includes(required)) throw new ClientMetadataError(`${field} must include ${required}`);
}

/**
 * This server only runs public clients (token endpoint auth "none"). A client
 * may still offer other methods: under MCP SEP-3149 the plural
 * `token_endpoint_auth_methods_supported` lists every method the client can
 * use, and the singular `token_endpoint_auth_method` is only a preference kept
 * for older servers (ChatGPT publishes `["none", "private_key_jwt"]` with
 * `"private_key_jwt"` as the preference). The client then picks a method from
 * the intersection with our metadata, which is "none". So: when the plural
 * list is present it must include "none" and decides; otherwise the singular
 * field, when present, must be "none".
 */
function assertPublicClientAuth(body: Record<string, unknown>): void {
  const methods = body.token_endpoint_auth_methods_supported;
  if (methods !== undefined) {
    if (!Array.isArray(methods) || methods.length === 0 || !methods.every((m) => typeof m === "string" && m.length > 0)) {
      throw new ClientMetadataError("token_endpoint_auth_methods_supported must be a non-empty array of strings");
    }
    if (!methods.includes("none")) {
      throw new ClientMetadataError("the client must support token endpoint auth method \"none\"");
    }
    return;
  }
  const method = body.token_endpoint_auth_method;
  if (method !== undefined && method !== "none") {
    throw new ClientMetadataError("only token_endpoint_auth_method \"none\" is supported");
  }
}

/** Validate a parsed metadata document against the URL it was served from. */
export function parseClientMetadataDocument(clientId: string, doc: unknown): ClientMetadata {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new ClientMetadataError("metadata document must be a JSON object");
  }
  const body = doc as Record<string, unknown>;
  if (body.client_id !== clientId) {
    throw new ClientMetadataError("metadata client_id does not match the document URL");
  }
  for (const forbidden of ["client_secret", "client_secret_expires_at", "registration_access_token"]) {
    if (forbidden in body) throw new ClientMetadataError(`metadata must not contain ${forbidden}`);
  }
  assertPublicClientAuth(body);
  // Real documents list grants this server never issues (Claude: jwt-bearer,
  // VS Code: device_code). As with DCR (RFC 7591 section 2) we ignore what we
  // don't support; the token endpoint only ever runs code + refresh anyway.
  // The client must still be able to use the authorization code flow.
  assertTypeList(body.grant_types, "grant_types", "authorization_code");
  assertTypeList(body.response_types, "response_types", "code");
  const redirectUris = body.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {
    throw new ClientMetadataError(`redirect_uris must list 1 to ${MAX_REDIRECT_URIS} URIs`);
  }
  for (const uri of redirectUris) {
    if (typeof uri !== "string") throw new ClientMetadataError("redirect_uris must be strings");
    const problem = validateRedirectUriForRegistration(uri);
    if (problem) throw new ClientMetadataError(problem);
  }
  const rawName = typeof body.client_name === "string" ? body.client_name.trim() : "";
  const fallbackName = new URL(clientId).hostname;
  return {
    clientId,
    name: sanitizeClientName(rawName) || fallbackName,
    redirectUris: [...new Set(redirectUris as string[])],
    logoUri: optionalHttpsUrl(body.logo_uri),
    clientUri: optionalHttpsUrl(body.client_uri),
  };
}

/** Single line, no control/bidi characters, bounded: shown on the consent page. */
export function sanitizeClientName(name: string): string {
  return name
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
}

export async function fetchClientMetadataDocument(clientId: string): Promise<ClientMetadata> {
  assertValidCimdClientId(clientId);
  let response: Response;
  try {
    response = await safeFetchHttp(clientId, {
      method: "GET",
      headers: { accept: "application/json", "user-agent": "Harly-MCP-AS/1" },
      signal: AbortSignal.timeout(CIMD_TIMEOUT_MS),
    });
  } catch {
    throw new ClientMetadataError("client metadata document could not be fetched");
  }
  if (response.status !== 200) {
    throw new ClientMetadataError(`client metadata document returned HTTP ${response.status}`);
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!/^application\/(?:[\w.+-]+\+)?json\b/i.test(contentType)) {
    throw new ClientMetadataError("client metadata document must be application/json");
  }
  const text = await readBounded(response, CIMD_MAX_BYTES);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ClientMetadataError("client metadata document is not valid JSON");
  }
  return parseClientMetadataDocument(clientId, json);
}

async function readBounded(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ClientMetadataError("client metadata document is too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
