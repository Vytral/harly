import { RouteDefinition } from "./types";
import { createLogger } from "@/lib/logger";

const log = createLogger("api-contracts");

/**
 * Validates that an HTTP Response object returned from a route handler
 * strictly complies with the Zod schema defined in the route contract for that HTTP status code.
 */
export async function validateRouteResponse(
  route: RouteDefinition,
  response: Response,
  expectedStatus?: number,
) {
  const status = expectedStatus ?? response.status;
  if (response.status !== status) {
    throw new Error(`Expected HTTP ${status}, received ${response.status}`);
  }

  const responseDef = route.responses[status];
  if (!responseDef) {
    throw new Error(
      `Status ${status} is not documented in contract for route ${route.method} ${route.path}`,
    );
  }

  const schema = "safeParse" in responseDef ? responseDef : responseDef.schema;
  if (!schema) throw new Error(`Status ${status} of ${route.path} has no body`);
  const json = await response.clone().json();
  const result = schema.safeParse(json);

  if (!result.success) {
    // Paths and codes only: the response holds the records themselves.
    log.error(
      {
        method: route.method,
        route: route.path,
        status,
        issues: result.error.issues.map((issue) => ({ path: issue.path.join("."), code: issue.code })),
      },
      "response does not satisfy its contract",
    );
  }
  if (!result.success) {
    throw new Error(
      `Response for ${route.method} ${route.path} does not satisfy its contract`,
    );
  }
  return json;
}
