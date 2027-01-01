import { z } from "zod";
import { NextResponse } from "next/server";

import { ApiError, type ApiKeyType, type ApiScope } from "@harly/api";
import {
  authenticateApiKey,
  requireOperation,
  requireScope,
  type ApiKeyContext,
} from "@/server/api/auth";
import type { OperationKey } from "@/features/workspaces/operation-permissions";
import {
  actorCanAccess,
  type ScopedResource,
} from "@/features/workspaces/actor-access";
import { isUnrestrictedScope } from "@/features/search/scope";
import {
  reserveIdempotencyKey,
  releaseIdempotencyReservation,
} from "@/server/api/idempotency";

export type ContractResponse<T extends z.ZodTypeAny = z.ZodTypeAny> = {
  description?: string;
  /** Omitted for a response without a body (a redirect). */
  schema?: T;
  examples?: Record<string, { summary?: string; value: unknown }>;
};

export type ContractRequestBody<T extends z.ZodTypeAny = z.ZodTypeAny> = {
  description?: string;
  /** Default true. When false, an empty body is read as `{}`. */
  required?: boolean;
  /** Refuse a larger body before anything buffers it. */
  maxBytes?: number;
  schema: T;
  examples?: Record<string, { summary?: string; value: unknown }>;
};

/** A request field that names a record the key's creator must be able to see. */
export type AccessRef = {
  from: "path" | "body" | "query";
  field: string;
  resource: ScopedResource;
};

/**
 * How an operation relates to the creator's role scope. Every operation says so
 * explicitly, so a new route cannot ship without deciding.
 *
 * - `none`: touches no job-scoped records (keys, webhooks, automations, `/me`).
 * - `unrestricted-only`: workspace-wide data; refused for a creator whose role
 *   is limited to departments, regions or assigned jobs.
 * - `scoped`: records named by `refs` are checked before the handler runs (a
 *   record outside the scope answers 404, like a missing one); handlers that
 *   list records filter them through `auth.access`.
 */
export type ContractAccess =
  | { records: "none" }
  | { records: "unrestricted-only" }
  | { records: "scoped"; refs?: readonly AccessRef[] };

const RESOURCE_LABEL: Record<ScopedResource, string> = {
  job: "Job",
  candidate: "Candidate",
  application: "Application",
  interview: "Interview",
  offer: "Offer",
  candidateRequest: "Request",
  task: "Task",
  poolEntry: "Pool entry",
  interviewInvitation: "Invitation",
  feedbackRequest: "Feedback request",
  importRun: "Import",
};

export type ContractDefinition = {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  operationId: string;
  summary: string;
  description?: string;
  tags?: string[];
  auth?: {
    scopes: ApiScope[];
    /**
     * Key types allowed to call this operation. Omit to allow any key type
     * that holds the scopes. Publishable keys are browser-exposed, so every
     * operation that changes existing data should be `["secret"]`.
     */
    keyTypes?: ApiKeyType[];
  };
  /**
   * The hiring operation this performs, when it is one of those in the shared
   * permission table. The key's creator must hold that table permission, so a
   * REST call needs what the dashboard needs for the same action.
   */
  operation?: OperationKey;
  /** Role-scope behavior; see {@link ContractAccess}. */
  access: ContractAccess;
  idempotent?: boolean;
  /** What is kept for an idempotent replay, when the response holds a secret. */
  storedResponse?: (body: unknown) => unknown;
  parameters?: {
    path?: z.ZodObject<z.ZodRawShape>;
    query?: z.ZodObject<z.ZodRawShape>;
    headers?: z.ZodObject<z.ZodRawShape>;
  };
  requestBody?: ContractRequestBody | z.ZodTypeAny;
  responses: Record<number, ContractResponse | z.ZodTypeAny>;
};

export type RouteContext<TParams = Record<string, string>> = {
  params?: Promise<TParams> | TParams;
};

export type RouteHandlerInput<TParams, TQuery, TBody> = {
  request: Request;
  params: TParams;
  query: TQuery;
  body: TBody;
  auth: ApiKeyContext;
};

export type RouteHandler<TParams, TQuery, TBody> = (
  input: RouteHandlerInput<TParams, TQuery, TBody>,
) => Promise<Response>;

/**
 * Stop reading once the body passes `maxBytes`, whatever `Content-Length`
 * claims. Reads a clone, so the request stays readable afterwards.
 */
async function assertBodyWithin(request: Request, maxBytes: number) {
  const reader = request.clone().body?.getReader();
  if (!reader) return;
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    size += value.byteLength;
    if (size > maxBytes) {
      // Not awaited: cancelling one branch of a cloned body only settles when
      // the other branch is cancelled too.
      void reader.cancel().catch(() => undefined);
      throw ApiError.badRequest("Request body is too large.");
    }
  }
}

function unwrapSchema<T extends z.ZodTypeAny>(
  value: T | ContractRequestBody<T>,
): T {
  return "schema" in value ? value.schema : value;
}

export function defineContract<const T extends ContractDefinition>(
  contract: T,
): T {
  return contract;
}

/** A list parameter takes every value of its key; any other takes the last. */
function takesList(field: unknown): boolean {
  const inner = field instanceof z.ZodOptional ? field.unwrap() : field;
  return inner instanceof z.ZodArray;
}

function parseObject<T extends z.ZodObject<z.ZodRawShape> | undefined>(
  schema: T,
  raw: Record<string, string>,
  all?: URLSearchParams,
): z.infer<NonNullable<T>> {
  if (!schema) return {} as z.infer<NonNullable<T>>;
  const parsed = {} as Record<string, unknown>;
  for (const [key, field] of Object.entries(schema.shape)) {
    const value = raw[key];
    if (value === undefined) continue;
    if (all && takesList(field)) {
      parsed[key] = all.getAll(key);
      continue;
    }
    if (field instanceof z.ZodNumber) {
      parsed[key] = Number(value);
      continue;
    }
    if (field instanceof z.ZodBoolean) {
      parsed[key] = value === "true";
      continue;
    }
    parsed[key] = value;
  }
  return schema.parse(parsed) as z.infer<NonNullable<T>>;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function parseBody(
  request: Request,
  bodySchema?: ContractRequestBody | z.ZodTypeAny,
) {
  if (!bodySchema) return undefined;
  if (request.method === "GET" || request.method === "DELETE") return undefined;
  const optional = "required" in bodySchema && bodySchema.required === false;
  if (optional) {
    // Only a truly empty body counts as "not sent"; malformed JSON still fails.
    const text = await request.text();
    const json = text.trim() === "" ? {} : parseJson(text);
    return unwrapSchema(bodySchema).parse(json);
  }
  const json = await request.json().catch(() => null);
  return unwrapSchema(bodySchema).parse(json);
}

function refValues(
  ref: AccessRef,
  input: { params: unknown; query: unknown; body: unknown },
): string[] {
  const source = (
    ref.from === "path" ? input.params : ref.from === "query" ? input.query : input.body
  ) as Record<string, unknown> | undefined | null;
  const value = source?.[ref.field];
  if (value === undefined || value === null) return [];
  return (Array.isArray(value) ? value : [value]).filter(
    (item): item is string => typeof item === "string",
  );
}

/**
 * Apply the contract's role-scope declaration for the key's creator. Runs after
 * the request is parsed and before the handler, so no service sees a record
 * the creator could not open in the app.
 */
async function enforceContractAccess(
  access: ContractAccess,
  auth: ApiKeyContext,
  input: { params: unknown; query: unknown; body: unknown },
): Promise<void> {
  if (access.records === "none") return;
  if (access.records === "unrestricted-only") {
    if (!isUnrestrictedScope(auth.access.scope)) {
      throw ApiError.forbidden(
        "This endpoint is workspace-wide and needs a key created by a member whose role is not limited to specific jobs.",
      );
    }
    return;
  }
  for (const ref of access.refs ?? []) {
    for (const id of refValues(ref, input)) {
      if (!(await actorCanAccess(auth.access, ref.resource, id))) {
        throw ApiError.notFound(`${RESOURCE_LABEL[ref.resource]} not found.`);
      }
    }
  }
}

export function buildRouteHandler<
  TContract extends ContractDefinition,
  TParams extends Record<string, string> = Record<string, string>,
  TQuery = unknown,
  TBody = unknown,
>(contract: TContract, handler: RouteHandler<TParams, TQuery, TBody>) {
  return (async (
    request: Request,
    context: RouteContext<TParams> = {},
  ): Promise<Response> => {
    try {
      const auth = await authenticateApiKey(
        request,
        contract.auth?.scopes?.[0],
      );
      if (
        contract.auth?.keyTypes &&
        !contract.auth.keyTypes.includes(auth.type)
      ) {
        throw ApiError.forbidden(
          `This operation requires a ${contract.auth.keyTypes.join(" or ")} API key.`,
        );
      }
      if (contract.auth?.scopes) {
        for (const scope of contract.auth.scopes.slice(1)) {
          requireScope(auth, scope);
        }
      }

      if (contract.operation) requireOperation(auth, contract.operation);

      const requestBody = contract.requestBody;
      if (requestBody && "maxBytes" in requestBody && requestBody.maxBytes) {
        await assertBodyWithin(request, requestBody.maxBytes);
      }

      const idempotency =
        (contract.method === "POST" || contract.method === "PUT" || contract.method === "PATCH") && contract.idempotent
          ? await reserveIdempotencyKey(request, auth, { path: contract.path })
          : null;
      if (idempotency?.kind === "replay") {
        return NextResponse.json(idempotency.response.body, {
          status: idempotency.response.status,
          headers: { "Idempotent-Replayed": "true" },
        });
      }

      const params = parseObject(contract.parameters?.path, {
        ...(await Promise.resolve(context.params ?? {})),
      } as Record<string, string>);
      const searchParams = new URL(request.url).searchParams;
      const query = parseObject(
        contract.parameters?.query,
        Object.fromEntries(searchParams.entries()),
        searchParams,
      );
      const body = (await parseBody(request, contract.requestBody)) as TBody;
      await enforceContractAccess(contract.access, auth, { params, query, body });

      const response = await handler({
        request,
        params,
        query,
        body,
        auth,
      } as RouteHandlerInput<TParams, TQuery, TBody>);

      if (idempotency?.kind === "reserved") {
        await idempotency.complete({
          status: response.status,
          body: (contract.storedResponse ?? ((body: unknown) => body))(await response.clone().json()),
        });
      }
      return response;
    } catch (error) {
      await Promise.resolve(releaseIdempotencyReservation(request)).catch(
        () => undefined,
      );
      throw error;
    }
  }) as unknown as (request: Request, context?: unknown) => Promise<Response>;
}

export function jsonSchema(schema: z.ZodTypeAny) {
  const converted = z.toJSONSchema(schema, { unrepresentable: "any" });
  const rest = { ...(converted as Record<string, unknown>) };
  delete rest.$schema;
  return rest;
}
