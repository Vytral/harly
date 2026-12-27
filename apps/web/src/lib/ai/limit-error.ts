/** The workspace's monthly AI token limit refused a call before it was made. */
export class AiLimitError extends Error {
  constructor() {
    // Read by people where nothing translates it: automation run history, MCP.
    super("The workspace reached its monthly AI token limit, so the AI call was not made.");
    this.name = "AiLimitError";
  }
}

export function isAiLimitError(error: unknown): error is AiLimitError {
  return error instanceof Error && error.name === "AiLimitError";
}
